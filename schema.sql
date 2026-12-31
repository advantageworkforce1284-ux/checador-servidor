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
