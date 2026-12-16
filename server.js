'use strict';
// VibeRounds Case Based Clinical Analytics App: server (row B1).
// Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
//
// What is here (B1): schema (SCHEMA_SQL), /api/init-schema, /api/import-fhir into per-batch tables, /api/db-overview,
// batch and batch-group delete. Same per-batch table shape as the cohort app (CD-4), so one imported batch works in both.
// Cohort routes and tables (cohorts, concept_overrides, pico_templates, snomed cohort builder) are deliberately not copied.
//
// Not here yet: sign-in, roles, audit log, read-only connection (row B2), the UI (rows B4, C3). Until B2 only the
// counts-only read routes are open; everything that adds or deletes data needs IMPORT_PASSWORD (fails closed).
//
// Run:  node server.js          Self-test (no database):  node server.js --selftest

require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');
const { from: copyFrom } = require('pg-copy-streams');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

// ---- Batch names -------------------------------------------------------------------------------------------------
// PostgreSQL cuts identifiers at 63 bytes without a warning, so two long batch names could silently share tables.
// The longest name built from a suffix is  idx_fhir_<suffix>_immunization_patient_id  (33 + suffix), hence 30.
const MAX_SUFFIX = 30;
// Lower-cased because PostgreSQL stores unquoted table names in lower case (same rule as the cohort app's population.js).
const sanitizeBatchId = (v) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
const validSuffix = (s) => typeof s === 'string' && s.length > 0 && s.length <= MAX_SUFFIX && /^[a-z0-9_]+$/.test(s);
// D05: a source label is the base name of what the caller sent (no folders), control characters removed, at most 120 characters. File names can hold names:
// only this label is stored, never a path.
const sourceLabel = (v) => { if (typeof v !== 'string') return null; const b = v.replace(/[\u0000-\u001f\u007f]/g, ' ').split(/[\\/]/).pop().trim(); return b ? b.slice(0, 120) : null; };
function assertSuffix(s) { if (!validSuffix(s)) { const e = new Error('Invalid batch id'); e.status = 400; throw e; } return s; }
// EMR-1 (FHIR_EMR_INTEGRATION.md): the batch suffix `emr` and `emr_<n>` belong to the EMR, which writes its de-identified feed straight into fhir_*_emr.
// This app never imports into them and never deletes them (a rebuild is the EMR's job: `npm run feed:rebuild` in the EMR repo). Reading them is unchanged.
// Checked on the suffix AFTER sanitizeBatchId, so `EMR`, `emr-1` and ` emr_2 ` are caught too.
const isReservedSuffix = (s) => /^emr(_\d+)?$/.test(String(s));
const reservedBody = (what) => ({ success: false, code: 'BATCH_RESERVED', error: `The batch name emr (and emr_<number>) belongs to the EMR feed: ${what} is not allowed here.` });
// group = every batch whose suffix is <base> or <base>_<number> (the "population" in the Explorer scope picker)
const baseOf = (suffix) => String(suffix).replace(/(_\d+)$/, '');
const groupMembers = (base, all) => all.filter(s => baseOf(s) === base);
// case_sets.batch_scope keys: batch:<suffix> or group:<base>
const keyExists = (key, all) => { const m = /^(group|batch):([a-z0-9_]+)$/.exec(key || ''); return !!m && (m[1] === 'batch' ? all.includes(m[2]) : all.some(s => baseOf(s) === m[2])); };
const keysLostBy = (drop, all, keys) => { const gone = new Set(drop); const left = all.filter(s => !gone.has(s)); return keys.filter(k => keyExists(k, all) && !keyExists(k, left)); };

// ---- Table definitions: one spec drives the base tables, the per-batch tables and their indexes ------------------------
// Column order = order of values passed to emit() during import (after fhir_resource_type; see DEFS below).
const FHIR_TABLES = [
  { type: 'patient',      tbl: 'fhir_patient',      res: 'Patient',            extra: 'gender VARCHAR(50), birth_date DATE, address JSONB', idx: [] },
  { type: 'encounter',    tbl: 'fhir_encounter',    res: 'Encounter',          extra: 'encounter_type VARCHAR(50), start_date TIMESTAMP, end_date TIMESTAMP', idx: [] },
  { type: 'observation',  tbl: 'fhir_observation',  res: 'Observation',        extra: 'code VARCHAR(50), code_system VARCHAR(255), value NUMERIC, unit VARCHAR(50), effective_date TIMESTAMP', idx: ['code'] },
  { type: 'diagnosis',    tbl: 'fhir_diagnosis',    res: 'Condition',          extra: 'code VARCHAR(50), code_system VARCHAR(255), onset_date DATE', idx: ['code'] },
  { type: 'procedure',    tbl: 'fhir_procedure',    res: 'Procedure',          extra: 'code VARCHAR(50), performed_date TIMESTAMP', idx: [] },
  { type: 'immunization', tbl: 'fhir_immunization', res: 'Immunization',       extra: 'vaccine_code VARCHAR(50), occurrence_date TIMESTAMP', idx: [] },
  { type: 'medication',   tbl: 'fhir_medication',   res: 'MedicationStatement', extra: 'medication_code VARCHAR(50), prescribed_date TIMESTAMP', idx: [] },
  { type: 'allergy',      tbl: 'fhir_allergy',      res: 'AllergyIntolerance', extra: 'substance VARCHAR(255), reaction VARCHAR(255), severity VARCHAR(50)', idx: [] }
];
const ORG_TABLE = 'fhir_organization';
const BATCH_TABLE_TYPES = [...FHIR_TABLES.map(t => t.type), 'organization'];
const LABELS = { patient: 'Patients', encounter: 'Encounters', observation: 'Observations', diagnosis: 'Conditions', procedure: 'Procedures', immunization: 'Immunizations', medication: 'Medications', allergy: 'Allergies' };

const tableDdl = (t, sfx) => `CREATE TABLE IF NOT EXISTS ${t.tbl}${sfx ? '_' + sfx : ''} (
  id SERIAL PRIMARY KEY,
  fhir_resource_id VARCHAR(255) UNIQUE NOT NULL,
  fhir_resource_type VARCHAR(50) NOT NULL DEFAULT '${t.res}',
  patient_id VARCHAR(255) NOT NULL,
  ${t.extra},
  json_content JSONB,
  imported_at TIMESTAMP DEFAULT NOW(),
  ingestion_batch_id VARCHAR(255)
);`;
const orgDdl = (sfx) => `CREATE TABLE IF NOT EXISTS ${ORG_TABLE}_${sfx} (
  id SERIAL PRIMARY KEY, fhir_resource_id VARCHAR(255) UNIQUE NOT NULL, name TEXT, city VARCHAR(255),
  state VARCHAR(50), zip VARCHAR(20), phone VARCHAR(50), json_content JSONB, ingestion_batch_id VARCHAR(255));`;
// One index name per table (the cohort app reused one name for every table, so most tables silently got no patient_id index).
const indexDdl = (t, sfx) => {
  const tbl = `${t.tbl}${sfx ? '_' + sfx : ''}`;
  const nm = (col) => `idx_fhir_${sfx ? sfx + '_' : ''}${t.type}_${col}`;
  return [`CREATE INDEX IF NOT EXISTS ${nm('patient_id')} ON ${tbl}(patient_id);`,
    `CREATE INDEX IF NOT EXISTS ${nm('batch')} ON ${tbl}(ingestion_batch_id);`,
    ...t.idx.map(c => `CREATE INDEX IF NOT EXISTS ${nm(c)} ON ${tbl}(${c});`)].join('\n');
};
const batchDdl = (sfx) => [...FHIR_TABLES.map(t => tableDdl(t, sfx) + '\n' + indexDdl(t, sfx)), orgDdl(sfx)];

// ---- Schema (single source of truth for /api/init-schema and start-up) -------------------------------------------------
// Reused as is from the cohort app: fhir_* base tables, app_settings, code_enrichment. New: the four case tables (plan section 6).
// users, sessions and audit_log are created by security.js (row B2). No clinical data is stored in the case tables:
// case_sets holds patient identifiers only.
const SCHEMA_SQL = `
-- Base FHIR tables (the per-batch tables fhir_*_<batch> have exactly this shape)
${FHIR_TABLES.map(t => tableDdl(t, '') + '\n' + indexDdl(t, '')).join('\n')}

-- App settings (shape shared with the cohort app; the server holds no AI key, see the DELETE below)
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMP DEFAULT NOW()
);
-- A6: an AI key or model saved on the server by an older version is removed at start-up (the browser now holds them)
DELETE FROM app_settings WHERE key IN ('openrouter_api_key', 'openrouter_model');

-- Code enrichment (V3 / V5): one decision per (domain, text_key), global across batches. Strings and codes only, no patient data.
CREATE TABLE IF NOT EXISTS code_enrichment (
  id SERIAL PRIMARY KEY,
  domain VARCHAR(2) NOT NULL CHECK (domain IN ('dx','rx','ob','pr','al','im')),
  text_key VARCHAR(500) NOT NULL,
  system VARCHAR(200),
  code VARCHAR(100),
  display VARCHAR(500),
  assertion VARCHAR(10) NOT NULL DEFAULT 'confirmed' CHECK (assertion IN ('confirmed','suspected','negated')),
  status VARCHAR(10) NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','edited','rejected')),
  confidence NUMERIC(4,3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  model VARCHAR(100),
  prompt_version VARCHAR(40),
  reviewed_by VARCHAR(60),
  reviewed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  llm_pick JSONB,
  bulk_approved BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (domain, text_key),
  CHECK (status NOT IN ('approved','edited') OR (code IS NOT NULL AND system IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
-- A database shared with the cohort app may hold an older code_enrichment without these two columns
ALTER TABLE code_enrichment ADD COLUMN IF NOT EXISTS llm_pick JSONB;
ALTER TABLE code_enrichment ADD COLUMN IF NOT EXISTS bulk_approved BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_code_enrichment_status ON code_enrichment(status);

-- Reference ranges (reviewer-edited, settings only, no patient data). A range belongs to (code, unit) and may be limited to a sex and an age band in whole years (age_min inclusive, age_max exclusive).
CREATE TABLE IF NOT EXISTS lab_ranges (
  id SERIAL PRIMARY KEY,
  code VARCHAR(100) NOT NULL,
  unit VARCHAR(40) NOT NULL,
  sex CHAR(1) CHECK (sex IS NULL OR sex IN ('M','F')),
  age_min INTEGER CHECK (age_min IS NULL OR age_min >= 0),
  age_max INTEGER CHECK (age_max IS NULL OR age_max >= 0),
  low NUMERIC,
  high NUMERIC,
  label VARCHAR(120),
  note VARCHAR(500),
  reviewed_by VARCHAR(60),
  reviewed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CHECK (low IS NOT NULL OR high IS NOT NULL),
  CHECK (low IS NULL OR high IS NULL OR low <= high),
  CHECK (age_min IS NULL OR age_max IS NULL OR age_min < age_max)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_ranges_variant ON lab_ranges (code, unit, COALESCE(sex,''), COALESCE(age_min,-1), COALESCE(age_max,-1));

-- Case app tables (plan section 6)
-- A saved basket: patient identifiers only (1 to 20), never clinical data
CREATE TABLE IF NOT EXISTS case_sets (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  owner_id INTEGER,
  batch_scope VARCHAR(255) NOT NULL CHECK (batch_scope ~ '^(group|batch):[a-z0-9_]+$'),
  patient_ids TEXT[] NOT NULL CHECK (cardinality(patient_ids) BETWEEN 1 AND 20),
  context JSONB,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
-- TASKS.md F1: saved outputs. One Result from the Output tab (with its AI notes), per user. Can hold patient-level data: not readable by the read-only role.
CREATE TABLE IF NOT EXISTS saved_outputs (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER,
  name VARCHAR(255) NOT NULL,
  run_id VARCHAR(100) NOT NULL,
  provider VARCHAR(64) NOT NULL,
  mode VARCHAR(2) NOT NULL,
  case_count INTEGER NOT NULL,
  section_count INTEGER NOT NULL,
  has_insights BOOLEAN NOT NULL DEFAULT FALSE,
  size_bytes INTEGER NOT NULL,
  body JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_saved_outputs_owner ON saved_outputs(owner_id, updated_at DESC);
-- Row L9b: saved criteria checks (a validated block tree per row: criteria only, no patient ids or results), per user. Not readable by the read-only role.
CREATE TABLE IF NOT EXISTS case_checks (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER,
  name VARCHAR(255) NOT NULL,
  mode VARCHAR(2) NOT NULL,
  size_bytes INTEGER NOT NULL,
  body JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_case_checks_owner ON case_checks(owner_id, updated_at DESC);
-- Row L18: a user's accept / reject of a suggested problem or drug link. Holds patient ids, so not readable by the read-only role.
CREATE TABLE IF NOT EXISTS case_suggestions (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER,
  scope VARCHAR(40) NOT NULL,
  patient_id VARCHAR(64) NOT NULL,
  item VARCHAR(90) NOT NULL,
  decision VARCHAR(8) NOT NULL CHECK (decision IN ('accepted','rejected')),
  decided_at TIMESTAMP DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_case_suggestions_one ON case_suggestions((COALESCE(owner_id, 0)), scope, patient_id, item);
-- User-saved or AI-drafted templates. A reviewed template must say who reviewed it and when (CD-8).
CREATE TABLE IF NOT EXISTS case_templates (
  id SERIAL PRIMARY KEY,
  key VARCHAR(80) UNIQUE,
  title TEXT,
  body JSONB NOT NULL,
  status VARCHAR(12) CHECK (status IN ('draft','reviewed','retired')),
  origin VARCHAR(12) CHECK (origin IN ('starter','user','ai')),
  reviewed_by VARCHAR(60),
  reviewed_at TIMESTAMP,
  CHECK (status IS DISTINCT FROM 'reviewed' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
-- Row E4b3 (decision E4b1, option a): user templates are private to their owner, so a key is unique per owner, not for everyone.
-- COALESCE makes owner-less rows (AUTH_DISABLED, dev only) share one owner slot, since NULLs are never equal in a unique index.
ALTER TABLE case_templates ADD COLUMN IF NOT EXISTS owner_id INTEGER;
ALTER TABLE case_templates DROP CONSTRAINT IF EXISTS case_templates_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS case_templates_owner_key ON case_templates (COALESCE(owner_id, 0), key);
-- Who accepted which version of the LLM disclaimer (written from row F2 on)
CREATE TABLE IF NOT EXISTS llm_consent (
  id SERIAL PRIMARY KEY,
  user_id INTEGER,
  disclaimer_version VARCHAR(20),
  accepted_at TIMESTAMP DEFAULT NOW(),
  session_hash CHAR(64)
);
-- Future library providers (phase J); empty in v1
CREATE TABLE IF NOT EXISTS provider_registry (
  id VARCHAR(80) PRIMARY KEY,
  kind VARCHAR(12),
  manifest JSONB,
  enabled BOOLEAN DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_case_sets_owner ON case_sets(owner_id, updated_at DESC);
-- D05: where each imported record came from. One row per batch + resource type + resource id (a later import of the same record replaces it).
-- Holds a source label (a file base name, a FHIR server host or "demo generator"), never record content. The fhir_* tables are not changed.
CREATE TABLE IF NOT EXISTS import_sources (
  id SERIAL PRIMARY KEY,
  batch VARCHAR(40) NOT NULL,
  resource_type VARCHAR(40) NOT NULL,
  resource_id VARCHAR(200) NOT NULL,
  source_label VARCHAR(120) NOT NULL,
  import_id VARCHAR(40) NOT NULL,
  imported_at TIMESTAMP NOT NULL DEFAULT NOW(),
  imported_by VARCHAR(120),
  UNIQUE (batch, resource_type, resource_id)
);
`;

// ---- Import helpers: tolerant value extraction so one odd resource cannot abort a file -----------------------------------
const stripRef = (r) => (typeof r === 'string' && r) ? r.replace(/^urn:uuid:/, '').replace(/^Patient\//, '') : null;
const cleanStr = (v) => (v === undefined || v === null) ? null : String(v).replace(/\u0000/g, '');
const safeDate = (v) => {
  if (!v) return null;
  const m = String(v).match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!m) return null;
  const mm = m[2] || '01', dd = m[3] || '01';
  return (+mm >= 1 && +mm <= 12 && +dd >= 1 && +dd <= 31) ? `${m[1]}-${mm}-${dd}` : null;
};
const safeTs = (v) => {
  if (!v) return null;
  const d = safeDate(v); if (!d) return null;
  const t = String(v).match(/T(\d{2}:\d{2}(?::\d{2})?)/);
  return t ? `${d} ${t[1]}` : d;
};
const safeNum = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const safeJson = (o) => JSON.stringify(o).replace(/\\u0000/g, '');

// Column order is the order of values passed to emit(); `upd` = columns refreshed when a resource id is imported again.
const DEFS = {
  organization: { tbl: ORG_TABLE,          ts: false, cols: ['fhir_resource_id','name','city','state','zip','phone','json_content','ingestion_batch_id'], upd: ['name','city','state','zip','phone','json_content'] },
  patient:      { tbl: 'fhir_patient',      ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','gender','birth_date','address','json_content','ingestion_batch_id'], upd: ['gender','birth_date','address','json_content','ingestion_batch_id'] },
  diagnosis:    { tbl: 'fhir_diagnosis',    ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','code','code_system','onset_date','json_content','ingestion_batch_id'], upd: ['patient_id','code','code_system','onset_date','json_content','ingestion_batch_id'] },
  observation:  { tbl: 'fhir_observation',  ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','code','code_system','value','unit','effective_date','json_content','ingestion_batch_id'], upd: ['patient_id','code','code_system','value','unit','effective_date','json_content','ingestion_batch_id'] },
  medication:   { tbl: 'fhir_medication',   ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','medication_code','prescribed_date','json_content','ingestion_batch_id'], upd: ['patient_id','medication_code','prescribed_date','json_content','ingestion_batch_id'] },
  encounter:    { tbl: 'fhir_encounter',    ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','encounter_type','start_date','end_date','json_content','ingestion_batch_id'], upd: ['patient_id','encounter_type','start_date','end_date','json_content','ingestion_batch_id'] },
  procedure:    { tbl: 'fhir_procedure',    ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','code','performed_date','json_content','ingestion_batch_id'], upd: ['patient_id','code','performed_date','json_content','ingestion_batch_id'] },
  immunization: { tbl: 'fhir_immunization', ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','vaccine_code','occurrence_date','json_content','ingestion_batch_id'], upd: ['patient_id','vaccine_code','occurrence_date','json_content','ingestion_batch_id'] },
  allergy:      { tbl: 'fhir_allergy',      ts: true,  cols: ['fhir_resource_id','fhir_resource_type','patient_id','substance','reaction','severity','json_content','ingestion_batch_id'], upd: ['patient_id','substance','reaction','severity','json_content','ingestion_batch_id'] }
};
const upsertSet = (d) => d.upd.map(c => `${c} = EXCLUDED.${c}`).join(', ') + (d.ts ? ', imported_at = NOW()' : '');
const csvField = (v) => (v === null || v === undefined) ? '' : '"' + String(v).replace(/"/g, '""') + '"';   // NULL = unquoted empty, everything else quoted

// One FHIR resource -> [defKey, values, counterName], or null for resource types the app does not store.
function mapResource(resource, resourceId, jsonContent, batchId) {
  const subj = () => stripRef(resource.subject?.reference) || stripRef(resource.patient?.reference) || 'unknown';
  switch (resource.resourceType) {
    case 'Organization': {
      const a = resource.address?.[0] || {};
      return ['organization', [resourceId, cleanStr(resource.name), cleanStr(a.city), cleanStr(a.state), cleanStr(a.postalCode), cleanStr(resource.telecom?.[0]?.value), jsonContent, batchId], 'organizations'];
    }
    case 'Patient':
      return ['patient', [resourceId, 'Patient', resourceId, resource.gender || 'unknown', safeDate(resource.birthDate), resource.address ? JSON.stringify(resource.address[0]) : null, jsonContent, batchId], 'patients'];
    case 'Condition':
      return ['diagnosis', [resourceId, 'Condition', subj(), resource.code?.coding?.[0]?.code || null, resource.code?.coding?.[0]?.system || null, safeTs(resource.onsetDateTime || resource.recordedDate), jsonContent, batchId], 'conditions'];
    case 'Observation':
      return ['observation', [resourceId, 'Observation', subj(), resource.code?.coding?.[0]?.code || null, resource.code?.coding?.[0]?.system || null,
        safeNum(resource.valueQuantity?.value ?? resource.valueInteger ?? resource.valueString), resource.valueQuantity?.unit || null, safeTs(resource.effectiveDateTime || resource.issued), jsonContent, batchId], 'observations'];
    case 'MedicationStatement':
    case 'MedicationRequest':
      return ['medication', [resourceId, resource.resourceType, subj(), cleanStr(resource.medicationCodeableConcept?.coding?.[0]?.code) || null, safeTs(resource.effectiveDateTime || resource.authoredOn), jsonContent, batchId], 'medications'];
    case 'Encounter':
      return ['encounter', [resourceId, 'Encounter', subj(), resource.class?.code || null, safeTs(resource.period?.start), safeTs(resource.period?.end), jsonContent, batchId], 'encounters'];
    case 'Procedure':
      return ['procedure', [resourceId, 'Procedure', subj(), resource.code?.coding?.[0]?.code || null, safeTs(resource.performedDateTime || resource.performedPeriod?.start), jsonContent, batchId], 'procedures'];
    case 'Immunization':
      return ['immunization', [resourceId, 'Immunization', stripRef(resource.patient?.reference) || stripRef(resource.subject?.reference) || 'unknown', resource.vaccineCode?.coding?.[0]?.code || null, safeTs(resource.occurrenceDateTime || resource.occurrenceString), jsonContent, batchId], 'immunizations'];
    case 'AllergyIntolerance':
      return ['allergy', [resourceId, 'AllergyIntolerance', resource.patient?.reference?.replace('Patient/', '') || null, resource.code?.coding?.[0]?.display || resource.code?.text || null,
        resource.reaction?.[0]?.manifestation?.[0]?.coding?.[0]?.display || null, resource.reaction?.[0]?.severity || null, jsonContent, batchId], 'allergies'];
    default: return null;
  }
}

// ---- The app ---------------------------------------------------------------------------------------------------------
// ---- Read-only connection (row B2c) -------------------------------------------------------------------------------------
// Everything that runs generated or user-written SQL (case analytics, the LLM query tier) must use this pool, never the owner pool.
// DATABASE_READONLY_URL names a SELECT-only role (see db-readonly.sql). With REQUIRE_READONLY=true the server refuses to start
// without one (fails closed); without it the owner pool is used and a warning is logged.
const SENSITIVE_TABLES = ['users', 'sessions', 'audit_log', 'app_settings', 'llm_consent', 'case_sets', 'saved_outputs', 'case_checks', 'case_suggestions', 'lab_ranges'];
const LOCK_READONLY_SQL = `
DO $$
DECLARE t text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vibe_readonly') THEN
    FOREACH t IN ARRAY ARRAY[${SENSITIVE_TABLES.map(x => `'${x}'`).join(', ')}] LOOP
      IF to_regclass('public.' || t) IS NOT NULL THEN EXECUTE format('REVOKE ALL ON public.%I FROM vibe_readonly', t); END IF;
    END LOOP;
  END IF;
END $$;`;
// New tables are readable by the role through default privileges, so call this after the app has created its tables.
async function lockReadonlyRole(db) { await db.query(LOCK_READONLY_SQL); }

function resolveReadonly({ env = process.env, pool, logger = console, makeRo = makeReadonlyPool } = {}) {
  const required = String(env.REQUIRE_READONLY).toLowerCase() === 'true';
  const url = (env.DATABASE_READONLY_URL || '').trim();
  if (!url) {
    if (required) throw new Error('REQUIRE_READONLY=true but DATABASE_READONLY_URL is not set. Create the role with db-readonly.sql and set the URL.');
    logger.warn('WARNING: no DATABASE_READONLY_URL, so analytics and AI-written SQL would run with the owner connection. Set it and REQUIRE_READONLY=true.');
    return { pool, isolated: false, required };
  }
  if (url === (env.DATABASE_URL || '').trim()) {
    if (required) throw new Error('DATABASE_READONLY_URL is the same as DATABASE_URL: it must be a separate SELECT-only role.');
    logger.warn('WARNING: DATABASE_READONLY_URL equals DATABASE_URL, so it is not read-only.');
    return { pool, isolated: false, required };
  }
  return { pool: makeRo(env), isolated: true, required };
}
// S8.15g4 (finding 15): with TLS on, the database server's certificate is now checked. DB_SSL_CA (PEM text or a file path) adds
// a certificate authority; DB_SSL_INSECURE=true restores the old no-check behaviour and is logged as a warning at start-up.
function sslOption(env = process.env, useSsl = true) {
  if (!useSsl) return false;
  const o = { rejectUnauthorized: String(env.DB_SSL_INSECURE).toLowerCase() !== 'true' };
  const ca = (env.DB_SSL_CA || '').trim();
  if (ca) o.ca = /BEGIN CERTIFICATE/.test(ca) ? ca : fs.readFileSync(ca, 'utf8');
  return o;
}
function makeReadonlyPool(env = process.env) {
  const url = env.DATABASE_READONLY_URL;
  const useSsl = env.DB_SSL === 'true' || (env.DB_SSL !== 'false' && /\.render\.com/.test(url));
  return new Pool({ connectionString: url, ssl: sslOption(env, useSsl) });
}
// Problems with a read-only pool (empty list = fine): superuser, or able to create objects in the public schema.
async function checkReadonlyRole(db) {
  const r = await db.query(`SELECT r.rolsuper, has_schema_privilege(current_user, 'public', 'CREATE') AS can_create, current_user AS who
    FROM pg_roles r WHERE r.rolname = current_user`);
  const x = r.rows[0] || {}, problems = [];
  if (x.rolsuper) problems.push(`${x.who} is a superuser`);
  if (x.can_create) problems.push(`${x.who} can create objects in schema public`);
  return problems;
}

// Address to listen on: HOST if set, else every address on Render (RENDER is set there), else this machine only.
const listenHost = (env = process.env) => (env.HOST && env.HOST.trim()) || (env.RENDER ? '0.0.0.0' : '127.0.0.1');

function makePool(env = process.env) {
  const dbUrl = env.DATABASE_URL;
  const useSsl = env.DB_SSL === 'true' || (env.DB_SSL !== 'false' && !!dbUrl && /\.render\.com/.test(dbUrl));
  return new Pool(dbUrl ? { connectionString: dbUrl, ssl: sslOption(env, useSsl) } : {
    user: env.DB_USER || 'user', host: env.DB_HOST || 'localhost', database: env.DB_NAME || 'case_app',
    password: env.DB_PASSWORD || 'password', port: parseInt(env.DB_PORT || '5432', 10), ssl: sslOption(env, env.DB_SSL === 'true')
  });
}

function createApp({ pool, env = process.env, logger = console, authStore = null, auditStore = null, readonlyPool = null, port = null } = {}) {
  if (!pool) throw new Error('createApp needs a pool');
  const app = express();
  app.disable('x-powered-by');
  app.use(require('./http-headers').securityHeaders(env));   // S8.15g4b (finding 16): Host check and security headers on every answer, first
  const IMPORT_TOKEN = crypto.randomBytes(32).toString('hex');   // for the future FHIR connector, which imports over loopback
  app.locals.importToken = IMPORT_TOKEN;

  // Sign-in gate (row B2a): every /api/* call needs a session except login, me and logout. It is registered first, so an
  // anonymous request never reaches the import password gate or has its body read. `authStore` is for tests (in-memory store).
  // Read-only connection for generated SQL; `readonlyPool` is for tests. Throws at start-up if REQUIRE_READONLY=true and none is set.
  app.locals.readonly = readonlyPool ? { pool: readonlyPool, isolated: true, required: String(env.REQUIRE_READONLY).toLowerCase() === 'true' } : resolveReadonly({ env, pool, logger });
  const security = require('./security');
  // The audit recorder goes FIRST so it also sees what the gate refuses; the viewer routes (`audit:read`) come after the gate.
  const auditMod = security.audit(app, () => pool, { store: auditStore || undefined, env, logger });
  const authMod = security.auth(app, () => pool, { importToken: IMPORT_TOKEN, store: authStore || undefined, env, logger, audit: auditMod });
  auditMod.routes();
  app.locals.audit = auditMod;   // other modules record events with req.app.locals.audit.record({ req, action, category, outcome, details })
  app.locals.auth = authMod;   // main() calls app.locals.auth.ready() once the database is reachable

  // Password lock for anything that adds or deletes data. Fails closed: no IMPORT_PASSWORD set = refused. It runs BEFORE the
  // body parser, so an unauthenticated request never has its body read. 10 wrong passwords lock that address for 5 minutes.
  const gated = (req) => (req.method === 'POST' && (req.path === '/api/import-fhir' || req.path === '/api/init-schema' || req.path === '/api/ehr/fetch'))   // B4d3: a fetch ends in a loopback import that skips the password, so the fetch itself needs it
    || (req.method === 'DELETE' && /^\/api\/(batches|batch-groups)\//.test(req.path));
  const sha = v => crypto.createHash('sha256').update(String(v)).digest();
  const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
  const fails = new Map();
  app.use((req, res, next) => {
    if (!gated(req)) return next();
    const expected = env.IMPORT_PASSWORD;
    if (!expected) return res.status(503).json({ success: false, error: 'Imports and deletes are locked: set IMPORT_PASSWORD on the server and restart.' });
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || '?';
    const tok = req.get('x-import-token');
    if (tok && same(tok, IMPORT_TOKEN)) return next();
    const f = fails.get(ip);
    if (f && f.until > Date.now()) return res.status(429).json({ success: false, error: 'Too many wrong passwords. Try again in a few minutes.' });
    const given = req.get('x-import-password');
    if (given && same(given, expected)) { fails.delete(ip); return next(); }
    const expired = f && f.until > 0 && f.until <= Date.now();   // the count restarts only after a lock has run out (the cohort app reset it on every miss, so it never locked)
    const n = ((expired ? 0 : f && f.n) || 0) + 1;
    fails.set(ip, { n, until: n >= 10 ? Date.now() + 5 * 60 * 1000 : 0 });
    return res.status(401).json({ success: false, code: 'IMPORT_PASSWORD_REQUIRED', error: given ? 'Wrong import password.' : 'Import password required.' });
  });
  require('./case-file-routes').limitBody(app);   // S3.08b: the case-file check reads its own body with a 2 MB limit, before the import-sized parser
  // S8.15g4 (finding 12): a small default for every route (JSON_MAX_BYTES, default 6mb: saved outputs may hold 5 MB); only the import route
  // may be large (IMPORT_MAX_BYTES, default 512mb). Both parsers skip a body that an earlier parser has read.
  const smallJson = express.json({ limit: env.JSON_MAX_BYTES || '6mb' }), importJson = express.json({ limit: env.IMPORT_MAX_BYTES || '512mb' });
  app.use((req, res, next) => (req.method === 'POST' && req.path === '/api/import-fhir' ? importJson : smallJson)(req, res, next));
  // Bad JSON and similar parser errors: a JSON 400, not an HTML page
  app.use((err, req, res, next) => (err && err.status && err.status < 500) ? res.status(err.status).json({ success: false, error: 'Bad request: ' + (err.type || err.message) }) : next(err));

  const listBatchSuffixes = async (db = pool) => {
    const r = await db.query("SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1");
    return r.rows.map(x => x.suffix).filter(validSuffix);
  };
  const countsOf = async (db, suffix) => {
    assertSuffix(suffix);
    const out = {};
    for (const t of FHIR_TABLES) {
      try { out[LABELS[t.type]] = (await db.query(`SELECT COUNT(*)::int AS n FROM ${t.tbl}_${suffix}`)).rows[0].n; } catch (e) { out[LABELS[t.type]] = 0; }
    }
    return out;
  };
  const sumCounts = (list) => { const o = {}; for (const l of Object.values(LABELS)) o[l] = list.reduce((a, c) => a + (c[l] || 0), 0); return o; };
  const fail = (res, what, err) => { logger.error(what + ':', err.message); res.status(err.status || 500).json({ success: false, error: err.status ? err.message : what, details: err.status ? undefined : err.message }); };

  app.get('/api/db-info', async (req, res) => {
    try {
      const v = await pool.query('SELECT version() AS v, current_database() AS db, current_user AS usr');
      const t = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1");
      res.json({ success: true, database: { version: v.rows[0].v, name: v.rows[0].db, user: v.rows[0].usr, tables: t.rows.map(r => r.table_name) }, readonly: { isolated: app.locals.readonly.isolated, required: app.locals.readonly.required } });
    } catch (err) { fail(res, 'Failed to get database info', err); }
  });

  app.post('/api/init-schema', async (req, res) => {
    try { await pool.query(SCHEMA_SQL); await lockReadonlyRole(pool); res.json({ success: true, message: 'Database schema initialized successfully' }); }
    catch (err) { fail(res, 'Schema initialization failed', err); }
  });

  // ---- Synthetic data (row B4d1): generate in memory and return; nothing is written to the database. Loading the result goes
  // through /api/import-fhir (password gate and attestation). Permission data:import (security.js ROUTE_PERMISSIONS).
  app.get('/api/synthetic/profiles', (req, res) => {
    const { PROFILE_NAMES, CODINGS } = require('./synthetic');
    res.json({ success: true, profiles: ['default', ...PROFILE_NAMES], codings: CODINGS, limits: { count: { min: 1, max: 200 }, years: { min: 1, max: 20 } } });
  });
  app.post('/api/synthetic/generate', (req, res) => {
    const b = req.body || {};
    const { generateBundle, PROFILE_NAMES, CODINGS } = require('./synthetic');
    const intIn = (v, lo, hi, d) => { if (v === undefined || v === null || v === '') return d; const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
    const count = intIn(b.count, 1, 200, 20), years = intIn(b.years, 1, 20, 8);
    if (count === null) return res.status(400).json({ success: false, error: 'count must be a whole number from 1 to 200.' });
    if (years === null) return res.status(400).json({ success: false, error: 'years must be a whole number from 1 to 20.' });
    const profile = b.profile === undefined || b.profile === null || b.profile === '' ? 'default' : b.profile;
    if (profile !== 'default' && !PROFILE_NAMES.includes(profile)) return res.status(400).json({ success: false, error: 'Unknown profile. Known: default, ' + PROFILE_NAMES.join(', ') });
    const seed = b.seed === undefined || b.seed === null || b.seed === '' ? 'case-app' : String(b.seed);
    if (seed.length > 60) return res.status(400).json({ success: false, error: 'seed must be at most 60 characters.' });
    const coding = b.coding === undefined || b.coding === null || b.coding === '' ? undefined : b.coding;
    if (coding !== undefined && !(typeof coding === 'string' && CODINGS.includes(coding))) return res.status(400).json({ success: false, error: 'Unknown coding. Known: ' + CODINGS.join(', ') });
    try {
      const r = generateBundle({ count, years, seed, profile: profile === 'default' ? undefined : profile, ...(coding ? { coding } : {}) });
      res.json({ success: true, bundle: r.bundle, summary: r.summary });
    } catch (err) { fail(res, 'Synthetic generation failed', err); }
  });
  app.post('/api/synthetic/demo-pack', (req, res) => {
    try { const r = require('./demo-pack').buildDemoPack({ includeDm2Htn: !!(req.body && req.body.includeDm2Htn === true) }); res.json({ success: true, bundle: r.bundle, cases: r.cases }); }
    catch (err) { fail(res, 'Demo pack failed', err); }
  });

  // ---- Import -------------------------------------------------------------------------------------------------------
  app.post('/api/import-fhir', async (req, res) => {
    const body = req.body || {};
    const batchId = body.batchId;
    let bundle = body.bundle;
    // Accept a Bundle, a bare array of resources (NDJSON path) or a single resource
    if (Array.isArray(bundle)) bundle = { resourceType: 'Bundle', entry: bundle.map(r => (r && r.resource) ? r : { resource: r }) };
    else if (bundle && bundle.resourceType && bundle.resourceType !== 'Bundle') bundle = { resourceType: 'Bundle', entry: [{ resource: bundle }] };
    if (!batchId || typeof batchId !== 'string') return res.status(400).json({ success: false, error: 'batchId is required' });
    const suffix = sanitizeBatchId(batchId);
    if (!validSuffix(suffix)) return res.status(400).json({ success: false, error: `batchId must contain letters or digits and give a name of at most ${MAX_SUFFIX} characters (letters, digits, underscore).` });
    if (isReservedSuffix(suffix)) return res.status(403).json(reservedBody('import'));
    if (!bundle || !Array.isArray(bundle.entry)) return res.status(400).json({ success: false, error: 'Invalid FHIR Bundle format: expected a Bundle with an entry array, an array of resources, or a single resource' });
    // CD-11: only de-identified, ethically approved and legally permitted data. The caller must state that it confirmed this.
    if (body.attested !== true) return res.status(400).json({ success: false, code: 'ATTESTATION_REQUIRED', error: 'Import refused: confirm the data-use statement (only de-identified, ethically approved and legally permitted data) and send attested:true.' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['import:' + suffix]);   // two imports into one batch run one after the other
      for (const stmt of batchDdl(suffix)) await client.query(stmt);

      const counts = { patients: 0, conditions: 0, observations: 0, medications: 0, encounters: 0, procedures: 0, immunizations: 0, allergies: 0, organizations: 0, skipped: 0 };
      const skippedErrors = [];
      const srcSeen = new Map();                                   // D05: resource type + id of every record this request stored
      const insertSql = (d) => `INSERT INTO ${d.tbl}_${suffix} (${d.cols.join(', ')}${d.ts ? ', imported_at' : ''})
        VALUES (${d.cols.map((_, i) => '$' + (i + 1)).join(', ')}${d.ts ? ', NOW()' : ''})
        ON CONFLICT (fhir_resource_id) DO UPDATE SET ${upsertSet(d)}`;
      // Bulk path: COPY rows into a temp staging table, then one set-based upsert into the real table
      const bulkLoad = async (key, rows) => {
        const d = DEFS[key], stg = `stg_${key}`;
        await client.query(`DROP TABLE IF EXISTS ${stg}`);
        await client.query(`CREATE TEMP TABLE ${stg} ON COMMIT DROP AS SELECT ${d.cols.join(', ')} FROM ${d.tbl}_${suffix} WITH NO DATA`);
        const copyStream = client.query(copyFrom(`COPY ${stg} (${d.cols.join(', ')}) FROM STDIN WITH (FORMAT csv)`));
        function* chunks() { const PER = 2000; for (let i = 0; i < rows.length; i += PER) yield rows.slice(i, i + PER).map(r => r.map(csvField).join(',')).join('\n') + '\n'; }
        await pipeline(Readable.from(chunks()), copyStream);
        // DISTINCT ON keeps the last occurrence of a duplicated resource id (same as the row-by-row upsert)
        await client.query(`INSERT INTO ${d.tbl}_${suffix} (${d.cols.join(', ')}${d.ts ? ', imported_at' : ''})
          SELECT DISTINCT ON (fhir_resource_id) ${d.cols.join(', ')}${d.ts ? ', NOW()' : ''} FROM ${stg}
          ORDER BY fhir_resource_id, ctid DESC
          ON CONFLICT (fhir_resource_id) DO UPDATE SET ${upsertSet(d)}`);
        await client.query(`DROP TABLE ${stg}`);
      };
      // Fast mode (COPY) first; if anything fails the chunk is rolled back and replayed in safe mode, where each resource gets
      // its own savepoint and bad ones are skipped and counted.
      const runAll = async (safe) => {
        for (const k of Object.keys(counts)) counts[k] = 0;
        skippedErrors.length = 0;
        const buf = {}; for (const k of Object.keys(DEFS)) buf[k] = [];
        srcSeen.clear();
        let seq = 0;
        for (const entry of bundle.entry) {
          const resource = entry && entry.resource;
          if (!resource || !resource.resourceType) continue;
          const resourceId = cleanStr(resource.id) || `unknown_${Date.now()}_${seq++}`;
          if (safe) await client.query('SAVEPOINT res_sp');
          try {
            const m = mapResource(resource, resourceId, safeJson(resource), batchId);
            if (m) {
              if (safe) await client.query(insertSql(DEFS[m[0]]), m[1]); else buf[m[0]].push(m[1]);
              counts[m[2]]++; srcSeen.set(resource.resourceType + '/' + resourceId, [resource.resourceType, resourceId]);
            }
            if (safe) await client.query('RELEASE SAVEPOINT res_sp');
          } catch (rowErr) {
            if (!safe) throw rowErr;
            await client.query('ROLLBACK TO SAVEPOINT res_sp');
            counts.skipped++;
            if (skippedErrors.length < 5) skippedErrors.push(`${resource.resourceType}/${resourceId}: ${rowErr.message}`);
          }
        }
        if (!safe) for (const key of Object.keys(DEFS)) if (buf[key].length) await bulkLoad(key, buf[key]);
      };
      await client.query('SAVEPOINT chunk_sp');
      try { await runAll(false); await client.query('RELEASE SAVEPOINT chunk_sp'); }
      catch (fastErr) { logger.warn('Fast import failed, replaying in safe mode:', fastErr.message); await client.query('ROLLBACK TO SAVEPOINT chunk_sp'); await runAll(true); }
      // D05: remember where these records came from. A failure here never fails the import (the records are already stored).
      const label = sourceLabel(body.source), importId = crypto.randomUUID();
      let sourceRecorded = false;
      if (label && srcSeen.size) {
        await client.query('SAVEPOINT src_sp');
        try {
          const who = req.user && (req.user.email || req.user.username || req.user.id) ? String(req.user.email || req.user.username || req.user.id).slice(0, 120) : null, rows = [...srcSeen.values()];
          for (let i = 0; i < rows.length; i += 20000) {
            const part = rows.slice(i, i + 20000);
            await client.query(`INSERT INTO import_sources (batch, resource_type, resource_id, source_label, import_id, imported_by)
              SELECT $1, u.t, u.i, $2, $3, $4 FROM unnest($5::text[], $6::text[]) AS u(t, i)
              ON CONFLICT (batch, resource_type, resource_id) DO UPDATE SET source_label = EXCLUDED.source_label, import_id = EXCLUDED.import_id, imported_at = NOW(), imported_by = EXCLUDED.imported_by`,
            [suffix, label, importId, who, part.map(r => r[0].slice(0, 40)), part.map(r => r[1].slice(0, 200))]);
          }
          await client.query('RELEASE SAVEPOINT src_sp'); sourceRecorded = true;
        } catch (srcErr) { logger.warn('Import source not recorded:', srcErr.message); await client.query('ROLLBACK TO SAVEPOINT src_sp'); }
      }
      await client.query('COMMIT');
      res.json({ success: true, batchId, batchSuffix: suffix, tables: BATCH_TABLE_TYPES, imported: counts, skippedSamples: skippedErrors, ...(label ? { importId, sourceRecorded } : {}),
        message: `Successfully imported FHIR data batch ${batchId} into batch-specific tables` });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (e) { /* connection already gone */ }
      fail(res, 'Import failed', err);
    } finally { client.release(); }
  });

  // ---- Overview ----------------------------------------------------------------------------------------------------------
  app.get('/api/db-overview', async (req, res) => {
    try {
      if (req.query.batchId) {
        const suffix = assertSuffix(sanitizeBatchId(req.query.batchId));
        return res.json({ success: true, overview: await countsOf(pool, suffix), batchId: req.query.batchId });
      }
      const all = await listBatchSuffixes();
      const batches = [];
      for (const s of all) { const o = await countsOf(pool, s); batches.push({ batchId: s, originalBatchId: s, overview: o, empty: Object.values(o).every(n => n === 0) }); }
      const groups = new Map();
      for (const b of batches) { const base = baseOf(b.batchId); if (!groups.has(base)) groups.set(base, []); groups.get(base).push(b); }
      const batchGroups = [...groups].map(([baseName, list]) => ({ baseName, batchCount: list.length, batches: list.map(b => b.batchId), overview: sumCounts(list.map(b => b.overview)) }));
      let caseSets = 0;
      try { caseSets = (await pool.query('SELECT COUNT(*)::int AS n FROM case_sets')).rows[0].n; } catch (e) { /* schema not initialised yet */ }
      res.json({ success: true, batches, batchGroups, overview: { ...sumCounts(batches.map(b => b.overview)), CaseSets: caseSets }, totalBatches: batches.length, totalBatchGroups: batchGroups.length });
    } catch (err) { fail(res, 'Failed to fetch database overview', err); }
  });

  // ---- Delete -------------------------------------------------------------------------------------------------------------
  const CASE_LOCK = 7340212;
  // Saved case sets whose population stops existing when `drop` disappears (a batch key dies with its batch, a group key with its last batch)
  const caseSetsLostBy = async (db, drop, all) => {
    const r = await db.query('SELECT id, name, batch_scope FROM case_sets');
    const lost = new Set(keysLostBy(drop, all, [...new Set(r.rows.map(x => x.batch_scope))]));
    return r.rows.filter(x => lost.has(x.batch_scope));
  };
  const dropBatch = async (client, suffix) => { assertSuffix(suffix); if (isReservedSuffix(suffix)) { const e = new Error('The EMR feed batch cannot be dropped here'); e.status = 403; throw e; } for (const t of BATCH_TABLE_TYPES) await client.query(`DROP TABLE IF EXISTS "fhir_${t}_${suffix}"`); };
  const deleteSuffixes = async (res, drop, label) => {
    const client = await pool.connect();
    try {
      const all = await listBatchSuffixes();
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [CASE_LOCK]);
      const lost = await caseSetsLostBy(client, drop, all);
      if (lost.length) await client.query('DELETE FROM case_sets WHERE id = ANY($1)', [lost.map(r => r.id)]);
      for (const s of drop) await dropBatch(client, s);
      await client.query('SAVEPOINT src_del');                     // D05: the batch's source rows go with it (a database made before D05 may not have the table yet)
      try { await client.query('DELETE FROM import_sources WHERE batch = ANY($1::text[])', [drop]); await client.query('RELEASE SAVEPOINT src_del'); }
      catch (e) { await client.query('ROLLBACK TO SAVEPOINT src_del'); }
      await client.query('COMMIT');
      res.json({ success: true, deleted: drop, deletedCaseSets: lost.map(r => ({ id: r.id, name: r.name })), message: `${label} deleted` + (lost.length ? ` together with ${lost.length} saved case set(s) bound to it` : '') });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); fail(res, 'Delete failed', err); }
    finally { client.release(); }
  };
  // Preview for the delete confirmation: which saved case sets would go with this population (value: 'group:<base>' or a batch suffix)
  app.get('/api/populations/:value/case-sets', async (req, res) => {
    try {
      const all = await listBatchSuffixes();
      const raw = String(req.params.value || '');
      const drop = /^group:/i.test(raw) ? groupMembers(sanitizeBatchId(raw.slice(6)), all) : all.filter(s => s === sanitizeBatchId(raw.replace(/^batch:/i, '')));
      if (!drop.length) return res.status(404).json({ success: false, error: 'Population not found' });
      res.json({ success: true, caseSets: (await caseSetsLostBy(pool, drop, all)).map(r => ({ id: r.id, name: r.name })) });
    } catch (err) { fail(res, 'Failed to look up the case sets of this population', err); }
  });
  app.delete('/api/batches/:batchId', async (req, res) => {
    const suffix = sanitizeBatchId(req.params.batchId || '');
    if (isReservedSuffix(suffix)) return res.status(403).json(reservedBody('delete'));
    try {
      const all = await listBatchSuffixes();
      if (!validSuffix(suffix) || !all.includes(suffix)) return res.status(404).json({ success: false, error: 'Batch not found' });
      await deleteSuffixes(res, [suffix], `Batch ${suffix}`);
    } catch (err) { fail(res, 'Failed to delete batch', err); }
  });
  app.delete('/api/batch-groups/:baseName', async (req, res) => {
    const base = sanitizeBatchId(req.params.baseName || '');
    if (isReservedSuffix(base)) return res.status(403).json(reservedBody('delete'));
    try {
      const members = groupMembers(base, await listBatchSuffixes());
      if (members.some(isReservedSuffix)) return res.status(403).json(reservedBody('delete'));
      if (!members.length) return res.status(404).json({ success: false, error: 'Batch group not found' });
      await deleteSuffixes(res, members, `Batch group ${base} (${members.length} batch(es))`);
    } catch (err) { fail(res, 'Failed to delete batch group', err); }
  });

  // ---- FHIR server connector (row B4d3): the cohort app's /api/ehr/* routes (knowledge.js). A fetch imports over loopback with the
  // server's own import token (it skips the password lock, so /api/ehr/fetch is itself behind that lock, see `gated`). The loopback
  // import still has to carry attested:true (B4c); the connector does not send it until row B4d4. EHR_BASE_URL, EHR_ALLOW_HTTP and
  // EHR_ALLOWED_HOSTS are read by knowledge.js from process.env.
  const listenPort = port || parseInt(env.PORT || '3056', 10);
  require('./knowledge').fhirConnect(app, pool, { port: listenPort, importToken: IMPORT_TOKEN });

  // Patient Data Explorer (row C2a): reads through the read-only pool (app.locals.readonly), audited as phi.list by the rule in security.js
  require('./explorer').register(app, { pool });

  // Saved case sets (row C4a): case_sets through the main pool (the read-only role cannot read it), patient lookups through the read-only pool
  require('./cases').register(app, { pool });

  // Saved outputs (TASKS.md F1): save, list, open, rename, delete one Result per row; owner-private, main pool (the read-only role cannot read saved_outputs); audited by the rules in security.js
  require('./saved-outputs').register(app, { pool });

  // Case analytics (rows D1c1, D1c2): catalog and run routes; the engine reads through the read-only pool; audited as case.run by the rule in security.js
  require('./case-analytics').register(app, { pool });

  // S13.08f: installed profiles must be known BEFORE the catalog is built, because a profile's `analytic` block makes an analytic (`<key>-review`) at registration.
  require('./disease-profile').setActive(() => require('./market-active').active(env));   // S3.10c2b: installed profiles that are ON are used

  // Case analytic catalog (row D1c3): puts the analytics (today Case snapshot, V2) into the engine created just above
  require('./case-catalog').registerAll(app.locals.caseAnalytics);

  // Multi-case run (rows H1b, H1c): the same engine, one run over the basket, split per case; audited as case.run_multi
  require('./case-multi').register(app, { pool });

  // Drill-down (rows IR6a1, IR6a2): source records behind a table row or chart point, basket only, read-only pool; audited as phi.view (counts only)
  require('./case-drill').register(app, { pool });

  // Case versus cohort (row L4): latest lab values of each case against its batch, groups under 5 hidden; audited as phi.view (counts only)
  require('./case-vs-cohort').register(app, { pool });

  // Similar patients (row L10): per case, other patients of the batch scope matched on sex, age, problems and drugs; outcome shares, groups under 5 hidden; audited as phi.view (counts only)
  require('./case-similar').register(app, { pool });

  // Expected versus done (row L12): per diagnosis the demo dictionary's drugs, labs and screening and whether the case has a record with the exact code; audited as phi.view (counts only)
  require('./case-expected').register(app, { pool });

  // Case patterns (row CP4): per case, what stands out in its own dated record, read through the Explorer loader; audited as phi.view (counts only)
  require('./case-patterns').register(app);

  // Readmission and risk flags (row L16): per case, flags that list their recorded factors, no score; audited as phi.view (counts only)
  require('./case-flags').register(app, { pool });

  // Evidence search (row L17): a case question to PICO and a PubMed query from fixed word lists; the server sends nothing out; audited as phi.view
  require('./case-evidence').register(app, { pool });

  // Suggested problems and drug links (row L18): from the demo dictionary links; each user's accept / reject is kept and audited
  require('./case-suggest').register(app, { pool });

  // Run everything that fits (row L15): every analytic ready for the whole basket, one Result for Output; audited as case.run_all (mode and number of cases only)
  require('./case-run-all').register(app);

  // Criteria check (row L7): a cohort block tree run over one basket, met / not met per case and block; read-only pool; audited as phi.view (counts only)
  require('./case-criteria-routes').register(app, { pool });

  // Saved checks (row L9b): criteria models per user, owner-private, main pool; audited by the check.* rules in security.js (the model is never recorded)
  require('./case-checks').register(app, { pool });

  // Reference ranges (row C2): list, save, delete, demo-defaults switch and the units seen for a code; audited by the range.* rules in security.js
  require('./range-routes').register(app, { pool });

  // Templates (rows E4a2a, E4a2b): list and suggest routes, on the same case engine; audit rules in security.js
  require('./template-routes').setActive(() => require('./market-active').active(env));   // S3.10c2a: installed pathways that are ON are used
  require('./template-routes').register(app, { engine: app.locals.caseAnalytics, pool });

  // User-saved templates (row E4b3): owner-private, main pool; app:access like the other case routes; audited by the template.* rules in security.js
  require('./user-templates').register(app, { pool });

  // Enrichment review (row G2b2): a person approves, edits or rejects stored code proposals; app:access; audited by the enrichment.* rules in security.js
  require('./enrichment-routes').register(app, { pool });

  // Check a case file (row S3.08b): stateless POST /api/case-file/check, one Bundle in, which profiles suit it out; app:access; nothing written, audited as case.file_check (no body kept)
  require('./case-file-routes').register(app, { env });

  // Marketplace install (row S3.10b): admin only (market:admin); list, sync on request, install, on, off, remove; audited by action only (market.*)
  require('./market-routes').register(app, { env });

  // Case report (rows E5b1a, E5b1b): stateless POST /api/report builds a report from a Result the page sends; app:access; audited as case.report_build (no body kept)
  require('./report').register(app);

  // LLM consent API (rows F2a1, F2a2): status and consent; `requireCaseData` (llm-routes.js) is the gate for every case-data LLM route added later.
  // The master switch LLM_CASE_DATA_ENABLED is read from the same env as the rest of the app; audited by the llm.consent rule and the data.view rule in security.js
  // Row F2c3 adds POST /api/llm/case/preview: the case record comes from the Explorer loader (read-only pool); the route builds and keeps a preview and sends nothing.
  // (Query planning moved to the page in S34.22a; the guarded run route is POST /api/query/run.)
  require('./ai-audit-route').register(app, { getAudit: () => app.locals.audit });   // S34.25a1: consent and data-release audit rows written by the page (owner answer B); a failed write answers 503 and the page sends nothing
  require('./llm-routes').register(app, { pool, env, loadCase: (req, key) => app.locals.explorerLoadCase(key) });

  // Page script for imports (IMPROVE_PLAN T02): plain parsing code, no data
  for (const f of ['import-core.js', 'import-ui.js', 'case-file-ui.js', 'market-ui.js', 'llm-browser.js', 'llm-payload-browser.js', 'llm-prepare-browser.js', 'llm-evidence-browser.js', 'result-check-browser.js', 'llm-case-load-browser.js', 'llm-case-browser.js', 'llm-query-browser.js', 'llm-explore-browser.js', 'enrichment-propose-browser.js', 'llm-recommend-browser.js', 'llm-nextsteps-browser.js', 'ai-consent-browser.js', 'ai-audit-browser.js', 'output-key-insights.js', 'patient-graph.js', 'patient-graph-view.js', 'insight-prompt.js']) app.get('/' + f, (req, res) => res.sendFile(path.join(__dirname, f)));

  // Knowledge graph (TASKS.md B1): the demo concept dictionary and relations from terminology.js, for the page. No patient data.
  const { SYSTEMS, CONDITIONS, MEDICATIONS, LABS, PROCEDURES, RELATIONS } = require('./terminology');
  const terminologyData = 'window.TerminologyData = ' + JSON.stringify({ SYSTEMS, CONDITIONS, MEDICATIONS, LABS, PROCEDURES, RELATIONS }) + ';\n';
  app.get('/terminology-data.js', (req, res) => res.type('application/javascript').send(terminologyData));

  // The one-page UI arrives with rows B4 and C3; until then say so instead of a blank 404
  app.get(['/', '/index.html'], (req, res) => {
    const f = path.join(__dirname, 'index.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.type('text/plain').send('VibeRounds Case Based Clinical Analytics App (prototype). The UI arrives with rows B4 and C3; the API is up.');
  });

  return app;
}

// Start-up: create the schema, then listen (no request timeout, so long imports are not cut off)
async function main() {
  // S13.06c2: the built-in diseases become installed items once, so an admin can remove them and install them again.
  try { require('./market-active').ensureDefaults(process.env); } catch (err) { console.warn('[marketplace] built-in diseases are not seeded:', err.message); }
  const pool = makePool();
  pool.on('error', e => console.error('Database pool error:', e.message));
  let app;
  try { app = createApp({ pool, port: parseInt(process.env.PORT || '3056', 10) }); } catch (err) { console.error(err.message); process.exit(1); }
  try { await pool.query(SCHEMA_SQL); console.log('Database schema initialized successfully'); }
  catch (err) { console.error('Schema initialization failed (retry with POST /api/init-schema):', err.message); }
  try { await app.locals.audit.ready(); await app.locals.auth.ready(); } catch (err) { console.error('Sign-in or audit setup failed:', err.message); process.exit(1); }
  const ro = app.locals.readonly;
  try {
    await lockReadonlyRole(pool);
    if (ro.isolated) {
      const problems = await checkReadonlyRole(ro.pool);
      if (problems.length) { const msg = 'Read-only connection is not safe: ' + problems.join('; '); if (ro.required) throw new Error(msg); console.warn('WARNING: ' + msg); }
      else console.log('Read-only connection verified.');
    }
  } catch (err) { console.error('Read-only connection check failed:', err.message); process.exit(1); }
  const port = parseInt(process.env.PORT || '3056', 10);
  if (String(process.env.DB_SSL_INSECURE).toLowerCase() === 'true') console.warn('WARNING: DB_SSL_INSECURE=true: the database server certificate is not checked.');
  const host = listenHost(process.env);   // S8.15g4 (finding 13): this machine only, unless HOST is set or the app runs on Render
  const srv = app.listen(port, host, () => console.log(`Case app running at http://${host}:${port}`));
  srv.requestTimeout = 0; srv.headersTimeout = 120000; srv.keepAliveTimeout = 65000;
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { srv.close(); pool.end().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}

module.exports = { isReservedSuffix, createApp, makePool, sslOption, listenHost, resolveReadonly, checkReadonlyRole, lockReadonlyRole, SENSITIVE_TABLES, SCHEMA_SQL, FHIR_TABLES, MAX_SUFFIX, sanitizeBatchId, validSuffix, baseOf, groupMembers, keysLostBy, batchDdl, mapResource };

module.exports.selftest = () => {
  const assert = require('assert');
  assert.strictEqual(sanitizeBatchId('Demo Pack-1'), 'demo_pack_1');
  assert.strictEqual(sanitizeBatchId("a'; DROP TABLE x;--"), 'a___drop_table_x');
  assert.ok(!validSuffix('') && !validSuffix('x'.repeat(MAX_SUFFIX + 1)) && validSuffix('x'.repeat(MAX_SUFFIX)) && !validSuffix('a-b'));
  const all = ['a_1', 'a_2', 'ab_1', 'a', 'b'];
  assert.deepStrictEqual(groupMembers('a', all), ['a_1', 'a_2', 'a']);   // not ab_1
  assert.deepStrictEqual(keysLostBy(['a_1'], all, ['group:a', 'batch:a_1', 'batch:b']), ['batch:a_1']);
  assert.deepStrictEqual(keysLostBy(['a_1', 'a_2', 'a'], all, ['group:a', 'batch:a_1']).sort(), ['batch:a_1', 'group:a']);
  assert.deepStrictEqual(keysLostBy(['b'], all, ['batch:gone', 'bad key']), []);
  // every identifier the DDL builds for the longest allowed batch name fits PostgreSQL's 63-byte limit
  const names = batchDdl('x'.repeat(MAX_SUFFIX)).join('\n').match(/(?:TABLE IF NOT EXISTS|INDEX IF NOT EXISTS) (\w+)/g).map(s => s.split(' ').pop());
  assert.ok(names.length > 20 && names.every(n => n.length <= 63), 'identifier too long');
  assert.strictEqual(new Set(names).size, names.length, 'duplicate identifier in batch DDL');
  const m = mapResource({ resourceType: 'Observation', subject: { reference: 'urn:uuid:p1' }, code: { coding: [{ code: '4548-4', system: 's' }] }, valueQuantity: { value: '7.1', unit: '%' }, effectiveDateTime: '2024-03-05T10:20:30Z' }, 'o1', '{}', 'B');
  assert.deepStrictEqual(m.slice(0, 1).concat([m[1].slice(0, 8)]), ['observation', ['o1', 'Observation', 'p1', '4548-4', 's', 7.1, '%', '2024-03-05 10:20:30']]);
  assert.strictEqual(mapResource({ resourceType: 'Unknown' }, 'x', '{}', 'B'), null);
  assert.strictEqual(safeDate('2024-13-40'), null);
  assert.ok(!/cohorts|pico_templates|concept_overrides/.test(SCHEMA_SQL), 'cohort tables must not be created here');
  assert.ok(/case_sets/.test(SCHEMA_SQL) && /llm_consent/.test(SCHEMA_SQL) && /provider_registry/.test(SCHEMA_SQL) && /case_templates/.test(SCHEMA_SQL));
  assert.strictEqual(listenHost({}), '127.0.0.1'); assert.strictEqual(listenHost({ RENDER: 'true' }), '0.0.0.0'); assert.strictEqual(listenHost({ RENDER: 'true', HOST: ' 10.0.0.5 ' }), '10.0.0.5');
  assert.strictEqual(sslOption({}, false), false); assert.strictEqual(sslOption({}, true).rejectUnauthorized, true);
  assert.strictEqual(sslOption({ DB_SSL_INSECURE: 'true' }, true).rejectUnauthorized, false);
  assert.strictEqual(sslOption({ DB_SSL_CA: '-----BEGIN CERTIFICATE-----\nx' }, true).ca.slice(0, 5), '-----');
  console.log('server.js self-test: all checks passed');
  return module.exports;
};

if (require.main === module) { if (process.argv.includes('--selftest')) module.exports.selftest(); else main(); }
