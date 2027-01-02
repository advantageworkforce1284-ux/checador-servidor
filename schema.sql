-- Advantage Checador digital · esquema (se puede ejecutar varias veces sin dañar datos)

create table if not exists empresas (
  id text primary key,
  razon_social text not null,
  zona_horaria text not null default 'America/Monterrey',
  medir_distancia boolean not null default false,
  sede_lat double precision,
  sede_lng double precision,
  radio_m int not null default 150,
  precision_max_m int not null default 200,
  min_entre_marcas_seg int not null default 120,
  max_jornada_horas int not null default 16,
  permitir_reingreso boolean not null default false,
  aviso_version text not null default '2027-01',
  aviso_texto text not null default 'Aviso de privacidad: escribe aquí el texto o el enlace.',
  retencion_meses int not null default 13,
  creada timestamptz not null default now()
);

create table if not exists empleados (
  empresa_id text not null references empresas(id),
  num text not null,
  nombre text not null default '',
  apellidos text not null default '',
  curp text,
  puesto text,
  sede text,
  turno text,
  tipo_jornada text,
  comida text,
  descanso text,
  fecha_ingreso date,
  supervisor text,
  contacto text,
  estatus text not null default 'activo',
  pin_hash text,
  salt text,
  intentos int not null default 0,
  bloqueado_hasta timestamptz,
  aviso_version text,
  aviso_fecha timestamptz,
  primary key (empresa_id, num)
);

create table if not exists marcas (
  id uuid primary key default gen_random_uuid(),
  empresa_id text not null,
  num text not null,
  tipo text not null check (tipo in ('ENTRADA','SALIDA_COMIDA','REGRESO_COMIDA','SALIDA')),
  jornada_fecha date not null,
  ts timestamptz not null default now(),
  lat double precision not null,
  lng double precision not null,
  precision_m int,
  dist_sede_m int,
  fuera_de_zona boolean,
  idem text not null,
  dispositivo text,
  dispositivo_id text,
  ip text,
  bandera text not null default ''
);
create unique index if not exists marcas_idem on marcas (empresa_id, idem);
create index if not exists marcas_emp_ts on marcas (empresa_id, num, ts desc);
create index if not exists marcas_emp_jornada on marcas (empresa_id, jornada_fecha);

-- La tabla de marcas solo se agrega. Solo la limpieza autorizada (después de un cierre entregado) puede borrar.
create or replace function marcas_solo_agregar() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('checador.purga', true) = 'on' then
    return old;
  end if;
  raise exception 'La tabla marcas es solo de agregar';
end $$;
drop trigger if exists marcas_nomod on marcas;
create trigger marcas_nomod before update or delete on marcas
  for each row execute function marcas_solo_agregar();

create table if not exists dispositivos (
  empresa_id text not null,
  num text not null,
  dispositivo_id text not null,
  primera timestamptz not null default now(),
  ultima timestamptz not null default now(),
  usos int not null default 1,
  primary key (empresa_id, num, dispositivo_id)
);
create index if not exists dispositivos_id on dispositivos (empresa_id, dispositivo_id);

create table if not exists bitacora (
  id bigserial primary key,
  ts timestamptz not null default now(),
  empresa_id text,
  tipo text not null,
  detalle text
);

-- Cierres mensuales: archivo entregado, huella de verificación y acuse antes de limpiar
create table if not exists cierres (
  id bigserial primary key,
  empresa_id text not null,
  periodo text not null,           -- AAAA-MM
  filas int not null,
  huella text not null,
  creado timestamptz not null default now(),
  acuse timestamptz,
  purgado timestamptz,
  unique (empresa_id, periodo)
);

-- ===== Fase 1: roles, sesiones, autorizaciones, sedes y turnos =====
alter table empresas add column if not exists es_prueba boolean not null default false;
alter table empresas add column if not exists horas_entre_jornadas int not null default 8;
alter table empresas add column if not exists ficha jsonb not null default '{}'::jsonb;
alter table bitacora add column if not exists actor text;

create table if not exists sedes (
  empresa_id text not null,
  nombre text not null,
  direccion text,
  lat double precision,
  lng double precision,
  radio_m int,
  notas text,
  primary key (empresa_id, nombre)
);

create table if not exists turnos (
  empresa_id text not null,
  nombre text not null,
  tipo_jornada text,
  entrada text,
  salida text,
  comida_min int,
  comida_modo text,
  descanso text,
  notas text,
  primary key (empresa_id, nombre)
);

-- Personas que entran al panel: 'advantage' (empresa ADVANTAGE), 'admin' (administrador de empresa) y 'supervisor' (de equipo)
create table if not exists usuarios_panel (
  id uuid primary key default gen_random_uuid(),
  empresa_id text not null,
  correo text not null,
  nombre text not null default '',
  rol text not null check (rol in ('advantage','admin','supervisor')),
  num text,
  sedes text,
  puede_aprobar boolean not null default false,
  pass_hash text,
  salt text,
  debe_cambiar boolean not null default true,
  activo boolean not null default true,
  intentos int not null default 0,
  bloqueado_hasta timestamptz,
  creado timestamptz not null default now(),
  ultimo_acceso timestamptz,
  unique (empresa_id, correo)
);

create table if not exists sesiones (
  token_hash text primary key,
  usuario_id uuid not null references usuarios_panel(id) on delete cascade,
  creada timestamptz not null default now(),
  ultima timestamptz not null default now(),
  ip text
);

-- Permiso de un supervisor para que alguien vuelva a entrar en el mismo ciclo de trabajo (un solo uso)
create table if not exists autorizaciones (
  id bigserial primary key,
  empresa_id text not null,
  num text not null,
  motivo text not null,
  dada_por text not null,
  creada timestamptz not null default now(),
  caduca timestamptz not null,
  usada timestamptz
);
create index if not exists autorizaciones_emp on autorizaciones (empresa_id, num, creada desc);

create unique index if not exists empleados_curp on empleados (empresa_id, curp) where curp is not null and curp <> '';

-- ===== Análisis de jornadas: reglas por empresa y ajustes =====
alter table empresas add column if not exists reglas jsonb not null default '{}'::jsonb;

-- Un ajuste nunca cambia la marca original: es un registro aparte con motivo, autor y estado
create table if not exists ajustes (
  id bigserial primary key,
  empresa_id text not null,
  num text not null,
  fecha date not null,
  campo text not null check (campo in ('ent','sc','rc','sal','inc')),
  valor_min int,
  valor_txt text,
  motivo text not null,
  por text not null,
  creado timestamptz not null default now(),
  estado text not null default 'pendiente' check (estado in ('pendiente','aprobado','rechazado')),
  resuelto_por text,
  resuelto_en timestamptz
);
create index if not exists ajustes_emp_fecha on ajustes (empresa_id, fecha);

-- El ajuste puede corregir una marca concreta (marca_id) o agregar una que faltó (marca_id vacío)
alter table ajustes add column if not exists marca_id uuid;
