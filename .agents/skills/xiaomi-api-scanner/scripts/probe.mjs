#!/usr/bin/env node
/**
 * Xiaomi Todo API Availability Probe (Zero-dependency Node.js ESM)
 *
 * Default behavior:
 *   - Reads local credentials from `.env.local` (never printed or persisted).
 *   - For each configured provider, runs a full Read -> Create -> Verify -> Delete
 *     round-trip using a temporary `[API-PROBE]` item (cleaned up in `finally`).
 *   - If credentials for a provider are missing, degrades gracefully to an
 *     unauthenticated endpoint reachability check (DNS/TLS/HTTP status) and
 *     outputs clear setup guidance for the missing environment variables.
 *
 * Usage:
 *   node .agents/skills/xiaomi-api-scanner/scripts/probe.mjs [options]
 *
 * Options:
 *   --provider <all|hyperconnect|webcookie>  Target provider (default: all)
 *   --read-only                              Only run read probe, skip write/delete loop
 *   --env <path>                             Path to env file (default: .env.local)
 *   --help, -h                               Show help
 */

import crypto from "node:crypto";
import path from "node:path";
import process from "node:process";
import {
  loadEnvFile,
  loginWithQr,
  PLUGIN_UA,
  refreshFromPassToken,
  writeEnvFile,
} from "./auth.mjs";

const AES_IV = Buffer.from("0102030405060708", "utf8");
const HYPERCONNECT_UA = PLUGIN_UA;
const WEB_UA = PLUGIN_UA;
const TODO_PC_PATH = "/mic/todo/pc/v1/user/records";
const TODO_MOBILE_PATH = "/mic/todo/v1/user/records";
const TODO_WEB_PATH = "/todo/v1/user/records";
const REQUEST_TIMEOUT_MS = 20_000;

function parseArgs(argv) {
  const opts = {
    provider: "all",
    readOnly: false,
    login: false,
    envPath: path.resolve(process.cwd(), ".env.local"),
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--read-only") {
      opts.readOnly = true;
    } else if (arg === "--login") {
      opts.login = true;
    } else if (arg === "--provider" && argv[i + 1]) {
      opts.provider = argv[++i].toLowerCase();
    } else if (arg === "--env" && argv[i + 1]) {
      opts.envPath = path.resolve(process.cwd(), argv[++i]);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Xiaomi Todo API Availability Probe

Usage:
  node .agents/skills/xiaomi-api-scanner/scripts/probe.mjs [options]

Options:
  --provider <all|hyperconnect|webcookie>  Target provider (default: all)
  --read-only                              Run read-only checks (skip create/delete loop)
  --login                                  Auto-launch QR login if credentials are missing/expired
  --env <path>                             Path to .env.local file (default: ./.env.local)
  --help, -h                               Show this help message
`);
}

function getEnv(fileVars, key, fallback = "") {
  const v = process.env[key] ?? fileVars[key] ?? fallback;
  return typeof v === "string" ? v.trim() : fallback;
}

function extractCookieValue(cookieHeader, name) {
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return "";
}

async function fetchWithTimeout(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    const setCookies = {};
    const rawSetCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const item of rawSetCookies) {
      const head = item.split(";")[0].trim();
      const eq = head.indexOf("=");
      if (eq > 0) {
        setCookies[head.slice(0, eq).trim()] = head.slice(eq + 1).trim();
      }
    }
    return {
      ok: true,
      status: res.status,
      url: res.url,
      headers: Object.fromEntries(res.headers.entries()),
      setCookies,
      body: text,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      setCookies: {},
      error: err?.name === "AbortError" ? "Request timeout" : String(err?.message || err),
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

function mergeCookieString(existingCookie, setCookies) {
  const map = new Map();
  for (const part of existingCookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
  }
  const updatedKeys = [];
  for (const [k, v] of Object.entries(setCookies || {})) {
    if (v && map.get(k) !== v) {
      map.set(k, v);
      updatedKeys.push(k);
    }
  }
  const merged = Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return { merged, updatedKeys };
}

function classifyUnauthStatus(res) {
  if (!res.ok) {
    return {
      status: "degraded_network_error",
      diagnosis: "temporary_or_network",
      detail: res.error,
    };
  }
  if (res.status === 401 || res.status === 403 || res.status === 302 || res.status === 307) {
    return {
      status: "unauthenticated_reachable",
      diagnosis: "endpoint_alive_auth_required",
      detail: `HTTP ${res.status} (expected auth gate without credentials)`,
    };
  }
  if (res.status === 404 || res.status === 410) {
    return {
      status: "endpoint_not_found",
      diagnosis: "suspected_permanent_or_moved",
      detail: `HTTP ${res.status} (endpoint may have moved or been retired)`,
    };
  }
  if (res.status >= 500 || res.status === 429) {
    return {
      status: "degraded_server_error",
      diagnosis: "temporary_server_issue",
      detail: `HTTP ${res.status}`,
    };
  }
  return {
    status: "unauthenticated_unexpected",
    diagnosis: "needs_inspection",
    detail: `HTTP ${res.status}`,
  };
}

// =============================================================================
// HyperConnect Crypto & Transport (mirrors MYHealer/xiaomi-notes-sdk)
// =============================================================================
function aesKeyFromSsecurity(ssecurity) {
  const key = Buffer.from(ssecurity, "base64");
  if (key.length !== 16 && key.length !== 32) {
    throw new Error(`Invalid ssecurity decoded key length: ${key.length} bytes`);
  }
  return key;
}

function aesEncryptBase64(plainText, ssecurity) {
  const key = aesKeyFromSsecurity(ssecurity);
  const algo = key.length === 16 ? "aes-128-cbc" : "aes-256-cbc";
  const cipher = crypto.createCipheriv(algo, key, AES_IV);
  const encrypted = Buffer.concat([
    cipher.update(String(plainText), "utf8"),
    cipher.final(),
  ]);
  return encrypted.toString("base64");
}

function aesDecryptBase64(cipherB64, ssecurity) {
  const key = aesKeyFromSsecurity(ssecurity);
  const algo = key.length === 16 ? "aes-128-cbc" : "aes-256-cbc";
  const decipher = crypto.createDecipheriv(algo, key, AES_IV);
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherB64.trim(), "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

function signHyperConnect(method, reqPath, params, ssecurity) {
  const parts = [method.toUpperCase(), reqPath];
  for (const k of Object.keys(params).sort()) {
    parts.push(`${k}=${params[k]}`);
  }
  parts.push(ssecurity);
  return crypto
    .createHash("sha1")
    .update(parts.join("&"), "utf8")
    .digest("base64");
}

function deframeXiaomiBody(body) {
  const lines = body.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; ) {
    const ln = lines[i].trim();
    if (!ln || ln === "0") {
      i += 1;
      continue;
    }
    if (/^[0-9a-fA-F]+$/.test(ln) && i + 1 < lines.length) {
      const expectedLen = Number.parseInt(ln, 16);
      if (lines[i + 1].length === expectedLen) {
        out.push(lines[i + 1].trim());
        i += 2;
        continue;
      }
    }
    out.push(ln);
    i += 1;
  }
  return out.join("");
}

function safeJsonParsePreserveBigInts(text) {
  // Quote 16+ digit integer values for id/tag/eTag fields to avoid IEEE-754 precision loss
  const normalized = text.replace(
    /("(?:id|tag|eTag|entityId|folderId)"\s*:\s*)(\d{15,})/g,
    '$1"$2"',
  );
  try {
    return JSON.parse(normalized);
  } catch {
    return { _rawPreview: text.slice(0, 300) };
  }
}

function decodeHyperConnectBody(rawBody, ssecurity) {
  const trimmed = rawBody.trimStart();
  if (trimmed.startsWith("@json:")) {
    return safeJsonParsePreserveBigInts(trimmed.slice(6));
  }
  const deframed = deframeXiaomiBody(trimmed);
  if (!deframed) return {};
  if (deframed.startsWith("{") || deframed.startsWith("[")) {
    return safeJsonParsePreserveBigInts(deframed);
  }
  try {
    const plain = aesDecryptBase64(deframed, ssecurity);
    return safeJsonParsePreserveBigInts(plain);
  } catch (err) {
    return { _decryptError: String(err?.message || err) };
  }
}

function buildProbeTodoRecord(title) {
  const now = Date.now();
  return {
    type: "entity",
    contentJson: {
      listType: 0,
      content: title,
      plainText: title,
      isFinish: 0,
      markFinishTime: 0,
      remindType: 0,
      remindRepeatType: 0,
      remindTime: 0,
      firstRemindTime: 0,
      customSortId: 1048576,
      createTime: now,
      lastModifiedTime: now,
      inputType: 0,
      expireTime: 0,
      hideType: 0,
      folderId: 0,
      colorLabel: 0,
      source: 0,
      localStatus: 0,
      serverStatus: 0,
      audioFileField: "",
      audioFileName: "",
      audioFileSize: 0,
      id: 0,
      assets: [],
    },
  };
}

class HyperConnectProbeClient {
  constructor({ host, userId, cUserId, serviceToken, ssecurity }) {
    this.host = host;
    this.userId = userId;
    this.cUserId = cUserId;
    this.serviceToken = serviceToken;
    this.ssecurity = ssecurity;
    this.count = 0;
  }

  cookieHeader() {
    const parts = [`serviceToken=${this.serviceToken}`];
    if (this.cUserId) parts.push(`cUserId=${this.cUserId}`);
    if (this.userId) parts.push(`userId=${this.userId}`);
    return parts.join("; ");
  }

  async request(method, reqPath, params = {}) {
    let currentHost = this.host;
    for (let hop = 0; hop < 5; hop++) {
      this.count += 1;
      const p = {
        _apkversion: "4.3.5",
        _apkversioncode: "43005",
        _backend: "false",
        _delta: "0",
        _count: String(this.count),
      };
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null || v === "") continue;
        p[k] = k.startsWith("_") ? String(v) : aesEncryptBase64(v, this.ssecurity);
      }
      p.signature = signHyperConnect(method, reqPath, p, this.ssecurity);

      const encoded = Object.entries(p)
        .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
        .join("&");

      const headers = {
        Cookie: this.cookieHeader(),
        "User-Agent": HYPERCONNECT_UA,
        "X-XIAOMI-SUPPORT-REDIRECT": "true",
        Accept: "*/*",
      };

      const url =
        method === "GET"
          ? `https://${currentHost}${reqPath}?${encoded}`
          : `https://${currentHost}${reqPath}`;
      const init =
        method === "GET"
          ? { method: "GET", headers, redirect: "manual" }
          : {
              method: "POST",
              headers: {
                ...headers,
                "Content-Type": "application/x-www-form-urlencoded",
              },
              body: encoded,
              redirect: "manual",
            };

      const res = await fetchWithTimeout(url, init);
      if (!res.ok) return { httpStatus: 0, error: res.error, latencyMs: res.latencyMs };

      const data = decodeHyperConnectBody(res.body, this.ssecurity);
      const redirectHost = data?.data?.redirectHost || data?.redirectHost;
      if (res.status === 200 && redirectHost) {
        currentHost = String(redirectHost).replace(/^https?:\/\//, "");
        continue;
      }
      return {
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        data,
        host: currentHost,
      };
    }
    return { httpStatus: 0, error: "Too many redirectHost hops" };
  }
}

async function probeHyperConnect(fileVars, readOnly) {
  const host = getEnv(fileVars, "XIAOMI_HC_HOST", "noteapi.micloud.xiaomi.net");
  const userId = getEnv(fileVars, "XIAOMI_HC_USER_ID");
  const cUserId = getEnv(fileVars, "XIAOMI_HC_C_USER_ID");
  const serviceToken = getEnv(fileVars, "XIAOMI_HC_SERVICE_TOKEN");
  const ssecurity = getEnv(fileVars, "XIAOMI_HC_SSECURITY");

  const missing = [];
  if (!serviceToken) missing.push("XIAOMI_HC_SERVICE_TOKEN");
  if (!ssecurity) missing.push("XIAOMI_HC_SSECURITY");
  if (!userId && !cUserId) missing.push("XIAOMI_HC_USER_ID (or XIAOMI_HC_C_USER_ID)");

  if (missing.length > 0) {
    const pcRes = await fetchWithTimeout(
      `https://${host}${TODO_PC_PATH}?limit=1`,
      {
        method: "GET",
        headers: { "User-Agent": HYPERCONNECT_UA, Accept: "*/*" },
        redirect: "manual",
      },
    );
    const mobileRes = await fetchWithTimeout(
      `https://${host}${TODO_MOBILE_PATH}?limit=1`,
      {
        method: "GET",
        headers: { "User-Agent": HYPERCONNECT_UA, Accept: "*/*" },
        redirect: "manual",
      },
    );
    const pcCheck = classifyUnauthStatus(pcRes);
    const mobileCheck = classifyUnauthStatus(mobileRes);
    return {
      provider: "HyperConnectProvider",
      host,
      mode: "unauthenticated-degraded",
      overallStatus: pcCheck.status,
      diagnosis: pcCheck.diagnosis,
      checks: {
        pcEndpoint: {
          path: TODO_PC_PATH,
          httpStatus: pcRes.status,
          latencyMs: pcRes.latencyMs,
          ...pcCheck,
        },
        mobileFallbackEndpoint: {
          path: TODO_MOBILE_PATH,
          httpStatus: mobileRes.status,
          latencyMs: mobileRes.latencyMs,
          ...mobileCheck,
        },
      },
      missingEnvVars: missing,
      guidance:
        "可运行 `node .agents/skills/xiaomi-api-scanner/scripts/auth.mjs`（或附加 `--login`）自动打开扫码页并提取全部双通道凭据写入 .env.local。",
    };
  }

  const client = new HyperConnectProbeClient({
    host,
    userId,
    cUserId,
    serviceToken,
    ssecurity,
  });

  const checks = {};
  let createdId = null;
  let createdETag = null;

  try {
    // 1. Read
    const readRes = await client.request("GET", TODO_PC_PATH, { limit: "10" });
    const readCode = readRes.data?.code;
    const readOk = readRes.httpStatus === 200 && readCode === 0;
    checks.read = {
      ok: readOk,
      httpStatus: readRes.httpStatus,
      apiCode: readCode ?? null,
      latencyMs: readRes.latencyMs,
      recordCount: Array.isArray(readRes.data?.data?.records)
        ? readRes.data.data.records.length
        : null,
      hasSyncToken: Boolean(readRes.data?.data?.syncToken),
    };

    if (!readOk) {
      const isAuth = readRes.httpStatus === 401 || readCode === 401;
      const isNotFound = readRes.httpStatus === 404 || readRes.httpStatus === 410;
      return {
        provider: "HyperConnectProvider",
        host,
        mode: readOnly ? "authenticated-read-only" : "authenticated-full-rw",
        overallStatus: isAuth
          ? "auth_expired"
          : isNotFound
            ? "endpoint_not_found"
            : "degraded_or_error",
        diagnosis: isAuth
          ? "credentials_expired"
          : isNotFound
            ? "suspected_permanent_or_moved"
            : "inspect_response",
        checks,
      };
    }

    if (readOnly) {
      return {
        provider: "HyperConnectProvider",
        host,
        mode: "authenticated-read-only",
        overallStatus: "healthy",
        diagnosis: "read_verified",
        checks,
      };
    }

    // 2. Create temporary todo
    const probeTitle = `[API-PROBE] ${new Date().toISOString()}`;
    const record = buildProbeTodoRecord(probeTitle);
    const createRes = await client.request("POST", TODO_PC_PATH, {
      record: JSON.stringify(record),
    });
    const createdRec = createRes.data?.data?.record;
    createdId = createdRec?.id ? String(createdRec.id) : null;
    createdETag = createdRec?.eTag
      ? String(createdRec.eTag)
      : createdRec?.tag
        ? String(createdRec.tag)
        : createdId;
    const createOk =
      createRes.httpStatus === 200 &&
      createRes.data?.code === 0 &&
      Boolean(createdId);
    checks.create = {
      ok: createOk,
      httpStatus: createRes.httpStatus,
      apiCode: createRes.data?.code ?? null,
      latencyMs: createRes.latencyMs,
      createdIdPresent: Boolean(createdId),
    };

    // 3. Verify read-back
    if (createOk) {
      const verifyRes = await client.request("GET", TODO_PC_PATH, { limit: "50" });
      const records = verifyRes.data?.data?.records || [];
      const found = records.find((r) => String(r?.id) === createdId);
      if (found?.eTag || found?.tag) {
        createdETag = String(found.eTag || found.tag);
      }
      checks.verify = {
        ok: Boolean(found),
        httpStatus: verifyRes.httpStatus,
        latencyMs: verifyRes.latencyMs,
      };
    }
  } finally {
    // 4. Cleanup temporary todo
    if (createdId && createdETag) {
      const delRes = await client.request(
        "POST",
        `${TODO_PC_PATH}/${encodeURIComponent(createdId)}/delete`,
        { eTag: createdETag },
      );
      checks.cleanup = {
        ok: delRes.httpStatus === 200 && delRes.data?.code === 0,
        httpStatus: delRes.httpStatus,
        apiCode: delRes.data?.code ?? null,
        latencyMs: delRes.latencyMs,
      };
    }
  }

  const allOk = Boolean(
    checks.read?.ok && checks.create?.ok && checks.verify?.ok && checks.cleanup?.ok,
  );
  return {
    provider: "HyperConnectProvider",
    host,
    mode: "authenticated-full-rw",
    overallStatus: allOk ? "healthy" : "partial_failure",
    diagnosis: allOk ? "full_rw_verified" : "write_or_cleanup_failed",
    checks,
  };
}

// =============================================================================
// WebCookieProvider Probe (i.mi.com)
// =============================================================================
async function probeWebCookie(fileVars, readOnly, envPath = "") {
  const host = getEnv(fileVars, "XIAOMI_WEB_HOST", "i.mi.com");
  let cookie = getEnv(fileVars, "XIAOMI_WEB_COOKIE");
  let xsrf =
    getEnv(fileVars, "XIAOMI_WEB_XSRF_TOKEN") ||
    extractCookieValue(cookie, "i.mi.com_ph");
  let webServiceToken = extractCookieValue(cookie, "serviceToken") || xsrf;
  const refreshedCookieKeys = new Set();

  const captureSetCookies = (res) => {
    if (!res?.ok || !res.setCookies || Object.keys(res.setCookies).length === 0) {
      return;
    }
    const { merged, updatedKeys } = mergeCookieString(cookie, res.setCookies);
    if (updatedKeys.length > 0) {
      cookie = merged;
      for (const k of updatedKeys) refreshedCookieKeys.add(k);
      const nextPh = extractCookieValue(cookie, "i.mi.com_ph");
      if (nextPh) xsrf = nextPh;
      const nextSt = extractCookieValue(cookie, "serviceToken");
      if (nextSt) webServiceToken = nextSt;
      if (envPath) {
        const updates = { XIAOMI_WEB_COOKIE: cookie };
        if (nextPh) updates.XIAOMI_WEB_XSRF_TOKEN = nextPh;
        writeEnvFile(envPath, updates);
      }
    }
  };

  const missing = [];
  if (!cookie) missing.push("XIAOMI_WEB_COOKIE");

  const listPath = TODO_WEB_PATH;
  if (missing.length > 0) {
    const res = await fetchWithTimeout(
      `https://${host}${listPath}?ts=${Date.now()}&limit=1`,
      {
        method: "GET",
        headers: {
          "User-Agent": WEB_UA,
          Referer: `https://${host}/note`,
        },
        redirect: "manual",
      },
    );
    const check = classifyUnauthStatus(res);
    return {
      provider: "WebCookieProvider",
      host,
      mode: "unauthenticated-degraded",
      overallStatus: check.status,
      diagnosis: check.diagnosis,
      checks: {
        todoListEndpoint: {
          path: listPath,
          httpStatus: res.status,
          latencyMs: res.latencyMs,
          ...check,
        },
      },
      missingEnvVars: missing,
      guidance:
        "可运行 `node .agents/skills/xiaomi-api-scanner/scripts/auth.mjs --provider webcookie` 独立扫码并写入 WebCookie 凭据到 .env.local。",
    };
  }

  const baseHeaders = {
    Cookie: cookie,
    Referer: `https://${host}/note`,
    "User-Agent": WEB_UA,
  };
  const checks = {};
  let createdId = null;
  let createdTag = null;

  try {
    // 1. Read native Web Todos
    const listRes = await fetchWithTimeout(
      `https://${host}${listPath}?ts=${Date.now()}&limit=10`,
      { method: "GET", headers: baseHeaders, redirect: "manual" },
    );
    captureSetCookies(listRes);
    const listJson = listRes.ok ? safeJsonParsePreserveBigInts(listRes.body) : {};
    const readOk =
      listRes.ok &&
      listRes.status === 200 &&
      (listJson?.code === 0 || listJson?.result === "ok") &&
      Array.isArray(listJson?.data?.records);
    checks.read = {
      ok: readOk,
      httpStatus: listRes.status,
      apiCode: listJson?.code ?? null,
      latencyMs: listRes.latencyMs,
      recordCount: Array.isArray(listJson?.data?.records)
        ? listJson.data.records.length
        : null,
    };

    if (!readOk) {
      const isAuth =
        listRes.status === 401 ||
        listRes.status === 302 ||
        listJson?.code === 401;
      const isNotFound = listRes.status === 404 || listRes.status === 410;
      return {
        provider: "WebCookieProvider",
        host,
        mode: readOnly ? "authenticated-read-only" : "authenticated-full-rw",
        overallStatus: isAuth
          ? "auth_expired"
          : isNotFound
            ? "endpoint_not_found"
            : "degraded_or_error",
        diagnosis: isAuth
          ? "credentials_expired"
          : isNotFound
            ? "suspected_permanent_or_moved"
            : "inspect_response",
        checks,
      };
    }

    if (readOnly) {
      return {
        provider: "WebCookieProvider",
        host,
        mode: "authenticated-read-only",
        overallStatus: "healthy",
        diagnosis: "read_verified",
        checks,
      };
    }

    // 2. Create temporary native todo via POST /todo/v1/user/records
    const now = Date.now();
    const recordPayload = JSON.stringify({
      type: "entity",
      contentJson: {
        listType: 0,
        customSortId: 1048576,
        createTime: now,
        lastModifiedTime: now,
        inputType: 0,
        expireTime: 0,
        hideType: 0,
        folderId: 0,
        colorLabel: 0,
        source: 0,
        localStatus: 0,
        serverStatus: 0,
        audioFileField: "",
        audioFileName: "",
        audioFileSize: 0,
        id: 0,
        content: `[API-PROBE] ${new Date(now).toISOString()}`,
        plainText: `[API-PROBE] ${new Date(now).toISOString()}`,
        isFinish: 0,
        markFinishTime: 0,
        remindType: 0,
        remindTime: 0,
        firstRemindTime: 0,
        remindRepeatType: 0,
        assets: [],
      },
    });
    const form = new URLSearchParams({
      record: recordPayload,
      serviceToken: webServiceToken,
    });
    const postHeaders = {
      ...baseHeaders,
      Origin: `https://${host}`,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      ...(xsrf ? { "X-XSRF-TOKEN": xsrf } : {}),
    };
    const createRes = await fetchWithTimeout(`https://${host}${TODO_WEB_PATH}`, {
      method: "POST",
      headers: postHeaders,
      body: form.toString(),
      redirect: "manual",
    });
    const createJson = createRes.ok
      ? safeJsonParsePreserveBigInts(createRes.body)
      : {};
    createdId = createJson?.data?.record?.id
      ? String(createJson.data.record.id)
      : null;
    createdTag = createJson?.data?.record?.eTag
      ? String(createJson.data.record.eTag)
      : createdId;
    const createOk =
      createRes.ok &&
      createRes.status === 200 &&
      (createJson?.code === 0 || createJson?.result === "ok") &&
      Boolean(createdId);
    checks.create = {
      ok: createOk,
      httpStatus: createRes.status,
      apiCode: createJson?.code ?? null,
      latencyMs: createRes.latencyMs,
      createdIdPresent: Boolean(createdId),
      xsrfPresent: Boolean(xsrf),
    };

    // 3. Verify read-back via list
    if (createOk) {
      const verifyRes = await fetchWithTimeout(
        `https://${host}${TODO_WEB_PATH}?ts=${Date.now()}&limit=200`,
        { method: "GET", headers: baseHeaders, redirect: "manual" },
      );
      const verifyJson = verifyRes.ok
        ? safeJsonParsePreserveBigInts(verifyRes.body)
        : {};
      const found = Array.isArray(verifyJson?.data?.records)
        ? verifyJson.data.records.find((r) => String(r.id) === createdId)
        : null;
      if (found?.eTag) {
        createdTag = String(found.eTag);
      }
      checks.verify = {
        ok: Boolean(found),
        httpStatus: verifyRes.status,
        latencyMs: verifyRes.latencyMs,
      };
    }
  } finally {
    // 4. Cleanup temporary todo (single-step permanent delete)
    if (createdId && createdTag) {
      const delHeaders = {
        ...baseHeaders,
        Origin: `https://${host}`,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        ...(xsrf ? { "X-XSRF-TOKEN": xsrf } : {}),
      };
      const delUrl = `https://${host}${TODO_WEB_PATH}/${encodeURIComponent(createdId)}/delete`;
      const delRes = await fetchWithTimeout(delUrl, {
        method: "POST",
        headers: delHeaders,
        body: new URLSearchParams({
          prevETag: createdTag,
          serviceToken: webServiceToken,
        }).toString(),
        redirect: "manual",
      });
      const delJson = delRes.ok
        ? safeJsonParsePreserveBigInts(delRes.body)
        : {};
      checks.cleanup = {
        ok:
          delRes.ok &&
          delRes.status === 200 &&
          (delJson?.code === 0 || delJson?.result === "ok"),
        httpStatus: delRes.status,
        apiCode: delJson?.code ?? null,
        latencyMs: delRes.latencyMs,
      };
    }
  }

  const allOk = Boolean(
    checks.read?.ok && checks.create?.ok && checks.verify?.ok && checks.cleanup?.ok,
  );
  return {
    provider: "WebCookieProvider",
    host,
    mode: "authenticated-full-rw",
    overallStatus: allOk ? "healthy" : "partial_failure",
    diagnosis: allOk ? "full_rw_verified" : "write_or_cleanup_failed",
    ...(refreshedCookieKeys.size > 0
      ? { refreshedCookieKeys: Array.from(refreshedCookieKeys) }
      : {}),
    checks,
  };
}

async function runTargets(targets, fileVars, readOnly, envPath) {
  const results = [];
  for (const target of targets) {
    if (target === "hyperconnect") {
      results.push(await probeHyperConnect(fileVars, readOnly));
    } else if (target === "webcookie") {
      results.push(await probeWebCookie(fileVars, readOnly, envPath));
    } else {
      console.error(`Unknown provider: ${target}`);
      process.exit(2);
    }
  }
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  let { exists: envFileExists, vars: fileVars } = loadEnvFile(opts.envPath);
  const targets =
    opts.provider === "all"
      ? ["hyperconnect", "webcookie"]
      : [opts.provider];

  let authAction = null;

  // If --login is set and credentials are missing, launch QR login first
  const missingAnyCred =
    !getEnv(fileVars, "XIAOMI_HC_SERVICE_TOKEN") ||
    !getEnv(fileVars, "XIAOMI_HC_SSECURITY") ||
    !getEnv(fileVars, "XIAOMI_WEB_COOKIE");
  if (opts.login && missingAnyCred) {
    if (getEnv(fileVars, "XIAOMI_PASS_TOKEN") && getEnv(fileVars, "XIAOMI_HC_USER_ID")) {
      authAction = await refreshFromPassToken(opts.envPath);
    }
    if (!authAction?.ok) {
      authAction = await loginWithQr({ envPath: opts.envPath });
    }
    ({ exists: envFileExists, vars: fileVars } = loadEnvFile(opts.envPath));
  }

  let results = await runTargets(targets, fileVars, opts.readOnly, opts.envPath);

  // Auto silent-refresh on 401 using strictly isolated per-channel passTokens
  const hcExpired = results.some(
    (r) =>
      r.provider === "HyperConnectProvider" &&
      r.overallStatus === "auth_expired",
  );
  const webExpired = results.some(
    (r) =>
      r.provider === "WebCookieProvider" && r.overallStatus === "auth_expired",
  );

  let refreshedAny = false;
  if (hcExpired && getEnv(fileVars, "XIAOMI_PASS_TOKEN")) {
    const refreshed = await refreshFromPassToken(opts.envPath, {
      provider: "hyperconnect",
    });
    authAction = refreshed;
    if (refreshed.ok) {
      refreshedAny = true;
    } else if (opts.login) {
      authAction = await loginWithQr({
        envPath: opts.envPath,
        provider: "hyperconnect",
      });
      if (authAction.ok) refreshedAny = true;
    }
  }

  if (webExpired && getEnv(fileVars, "XIAOMI_WEB_PASS_TOKEN")) {
    const refreshed = await refreshFromPassToken(opts.envPath, {
      provider: "webcookie",
    });
    authAction = refreshed;
    if (refreshed.ok) {
      refreshedAny = true;
    } else if (opts.login) {
      authAction = await loginWithQr({
        envPath: opts.envPath,
        provider: "webcookie",
      });
      if (authAction.ok) refreshedAny = true;
    }
  }

  if (refreshedAny) {
    ({ exists: envFileExists, vars: fileVars } = loadEnvFile(opts.envPath));
    results = await runTargets(targets, fileVars, opts.readOnly, opts.envPath);
  }

  const report = {
    probedAt: new Date().toISOString(),
    envFile: path.relative(process.cwd(), opts.envPath) || opts.envPath,
    envFileExists,
    readOnly: opts.readOnly,
    ...(authAction ? { authAction } : {}),
    results,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ fatalError: String(err?.message || err) }));
  process.exit(1);
});
