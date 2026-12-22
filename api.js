// api.js — клиент REST API «Максимум Операции» (FastAPI, /api/v1).
// Версия 1. Контракт: BACKEND_MAP.md. Работает в React Native (Expo) и в Node 20+ (тесты).
import AsyncStorage from '@react-native-async-storage/async-storage';

// Нативная multipart-загрузка фото (react-native-blob-util): обходит баг fetch на Android (RN 0.88),
// шлёт все файлы в одном запросе через собственный сетевой слой. В Node-тестах модуля нет — запасной fetch.
let BlobUtil = null;
try { BlobUtil = require('react-native-blob-util').default; } catch (e) { BlobUtil = null; }

const KEY_URL = '@max_api_url_v1';
const KEY_TOKENS = '@max_api_tokens_v1';
const KEY_USER = '@max_api_user_v1';
const TIMEOUT_MS = 25000;
const UPLOAD_TIMEOUT_MS = 120000;

let baseUrl = null;
let tokens = null;
let currentUser = null;
let refreshPromise = null;

export class ApiError extends Error {
  constructor(code, message, status = 0, details = []) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function normalizeUrl(url) {
  let n = String(url || '').trim().replace(/\/+$/, '');
  if (n && !n.endsWith('/api/v1')) n += '/api/v1';
  return n;
}

export async function configure(url) {
  baseUrl = normalizeUrl(url);
  await AsyncStorage.setItem(KEY_URL, baseUrl);
  return baseUrl;
}

export async function loadSavedSession() {
  baseUrl = (await AsyncStorage.getItem(KEY_URL)) || null;
  try { tokens = JSON.parse((await AsyncStorage.getItem(KEY_TOKENS)) || 'null'); } catch { tokens = null; }
  try { currentUser = JSON.parse((await AsyncStorage.getItem(KEY_USER)) || 'null'); } catch { currentUser = null; }
  return { baseUrl, user: currentUser, hasSession: !!(tokens && tokens.refreshToken) };
}

export function getBaseUrl() { return baseUrl; }
export function getCurrentUser() { return currentUser; }
export function hasSession() { return !!(tokens && tokens.refreshToken); }

async function saveSession(pair) {
  tokens = { accessToken: pair.accessToken, refreshToken: pair.refreshToken };
  currentUser = pair.user || currentUser;
  await AsyncStorage.setItem(KEY_TOKENS, JSON.stringify(tokens));
  if (pair.user) await AsyncStorage.setItem(KEY_USER, JSON.stringify(pair.user));
}

export async function clearSession() {
  tokens = null;
  currentUser = null;
  await AsyncStorage.removeItem(KEY_TOKENS);
  await AsyncStorage.removeItem(KEY_USER);
}

async function tryRefresh() {
  if (!tokens || !tokens.refreshToken) return false;
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(baseUrl + '/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        });
        if (!res.ok) return false;
        await saveSession(await res.json());
        return true;
      } catch {
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

async function parseError(res) {
  let code = 'HTTP_' + res.status;
  let message = 'Ошибка сервера (' + res.status + ')';
  let details = [];
  try {
    const data = await res.json();
    if (data && data.error) {
      code = data.error.code || code;
      message = data.error.message || message;
      details = data.error.details || [];
    } else if (data && data.detail) {
      message = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    }
  } catch { /* тело не JSON */ }
  if (res.status === 401) message = 'Неверный логин/пароль или сессия истекла';
  if (res.status === 409) message = message || 'Конфликт версий — обновите список и повторите';
  return new ApiError(code, message, res.status, details);
}

async function request(method, path, opts = {}) {
  const { body, headers = {}, formData, urlEncoded, auth = true, allowRefresh = true } = opts;
  if (!baseUrl) throw new ApiError('NO_URL', 'Адрес сервера не настроен (шестерёнка ⚙️)');
  const h = { ...headers };
  if (auth && tokens && tokens.accessToken) h.Authorization = 'Bearer ' + tokens.accessToken;
  const init = { method, headers: h };
  if (formData) {
    init.body = formData; // Content-Type выставит fetch сам (multipart boundary)
  } else if (urlEncoded) {
    h['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = Object.entries(urlEncoded).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v))).join('&');
  } else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  // Загрузка фото (multipart) может идти дольше обычного запроса — даём ей 120 секунд.
  const timeoutMs = formData ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (controller) init.signal = controller.signal;
  let res;
  try {
    res = await fetch(baseUrl + path, init);
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new ApiError('TIMEOUT', formData
        ? 'Фото загружается слишком долго. Проверьте сеть и повторите.'
        : 'Сервер слишком долго не отвечает. Проверьте сеть и повторите.', 0);
    }
    throw new ApiError('NETWORK', 'Нет связи с сервером. Проверьте Wi-Fi и адрес в настройках ⚙️', 0);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (res.status === 401 && auth && allowRefresh && tokens && tokens.refreshToken) {
    const ok = await tryRefresh();
    if (ok) return request(method, path, { ...opts, allowRefresh: false });
    await clearSession();
    throw new ApiError('SESSION_EXPIRED', 'Сессия истекла — войдите снова', 401);
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ---------- аутентификация ----------
export async function login(username, password) {
  const pair = await request('POST', '/auth/login', { body: { username, password }, auth: false });
  await saveSession(pair);
  return pair.user;
}

export async function logout() {
  try {
    if (tokens && tokens.refreshToken) {
      await request('POST', '/auth/logout', { body: { refreshToken: tokens.refreshToken } });
    }
  } catch { /* logout best-effort */ }
  await clearSession();
}

export const me = () => request('GET', '/me');

// ---------- справочники ----------
export const getTenants = () => request('GET', '/tenants');
export const createTenant = (name, floor) => request('POST', '/tenants', { body: { name, floor } });
export const setTenantActive = (id, isActive) => request('PATCH', '/tenants/' + id, { body: { isActive } });
export const getCategories = () => request('GET', '/categories');
export const createCategory = (name) => request('POST', '/categories', { body: { name } });
export const setCategoryActive = (id, isActive) => request('PATCH', '/categories/' + id, { body: { isActive } });

// ---------- заявки ----------
export function getRequests(filters = {}) {
  const q = new URLSearchParams();
  (filters.status || []).forEach((s) => q.append('status', s));
  if (filters.tenantId) q.set('tenantId', filters.tenantId);
  if (filters.assignedTo) q.set('assignedTo', filters.assignedTo);
  if (filters.cursor) q.set('cursor', filters.cursor);
  if (filters.limit) q.set('limit', String(filters.limit));
  const qs = q.toString();
  return request('GET', '/requests' + (qs ? '?' + qs : ''));
}

export const getRequest = (id) => request('GET', '/requests/' + id);

// clientRequestId стабилен при повторах (офлайн-очередь): он же Idempotency-Key.
export function createRequest({ tenantId, categoryId, comment, clientRequestId }) {
  const crid = clientRequestId || uuid();
  return request('POST', '/requests', {
    body: { tenantId, categoryId, comment: comment || '', clientRequestId: crid },
    headers: { 'Idempotency-Key': crid },
  });
}

export function assignRequest(id, opts = {}) {
  const body = {};
  if (opts.masterId) body.masterId = opts.masterId;
  if (opts.expectedVersion !== undefined) body.expectedVersion = opts.expectedVersion;
  return request('POST', '/requests/' + id + '/assign', { body });
}

export function buildFilesFormData(files, extra = {}) {
  const fd = new FormData();
  (files || []).forEach((f, i) => {
    const name = f.name || ('photo' + (i + 1) + '.jpg');
    const type = f.type || 'image/jpeg';
    if (f.uri) fd.append('files', { uri: f.uri, name, type }); // React Native
    else if (f.blob) fd.append('files', f.blob, name);          // Node/тесты
  });
  Object.entries(extra).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, String(v)); });
  return fd;
}

// Нативная multipart-загрузка всех фото в одном запросе (поток с диска, мимо fetch RN).
async function uploadMultipartNative(path, files, extra = {}) {
  const url = baseUrl + path;
  const parts = (files || []).map((f, i) => ({
    name: 'files',
    filename: f.name || ('photo' + (i + 1) + '.jpg'),
    type: f.type || 'image/jpeg',
    data: BlobUtil.wrap(String(f.uri).replace(/^file:\/\//, '')),
  }));
  Object.entries(extra).forEach(([k, v]) => { if (v !== undefined && v !== null) parts.push({ name: k, data: String(v) }); });
  const doUpload = () => BlobUtil.config({ timeout: UPLOAD_TIMEOUT_MS }).fetch(
    'POST', url,
    {
      Authorization: 'Bearer ' + (tokens ? tokens.accessToken : ''),
      'Content-Type': 'multipart/form-data',
    },
    parts,
  );
  let res = await doUpload();
  let status = res.info().status;
  if (status === 401 && tokens && tokens.refreshToken && (await tryRefresh())) {
    res = await doUpload();
    status = res.info().status;
  }
  let data = null;
  try { data = JSON.parse(res.text()); } catch (e) { /* не JSON */ }
  if (status < 200 || status >= 300) {
    const msg = (data && data.error && data.error.message) || (data && data.detail) || ('Ошибка сервера (' + status + ')');
    throw new ApiError('HTTP_' + status, typeof msg === 'string' ? msg : JSON.stringify(msg), status);
  }
  return data;
}

export async function addPhotos(id, files) {
  if (BlobUtil && (files || []).length && files.every(f => f.uri)) {
    return uploadMultipartNative('/requests/' + id + '/photos', files);
  }
  return request('POST', '/requests/' + id + '/photos', { formData: buildFilesFormData(files) });
}

export async function completeRequest(id, files, comment) {
  if (BlobUtil && (files || []).length && files.every(f => f.uri)) {
    return uploadMultipartNative('/requests/' + id + '/photo-reports', files, { comment: comment || '' });
  }
  return request('POST', '/requests/' + id + '/photo-reports', { formData: buildFilesFormData(files, { comment }) });
}

export const reopenRequest = (id, comment) =>
  request('POST', '/requests/' + id + '/reopen', { body: { comment } });

export const deleteRequest = (id) => request('DELETE', '/requests/' + id);

// ---------- сводка и синхронизация ----------
export const getSummary = () => request('GET', '/dashboard/summary');
export const syncChanges = (cursor, limit = 200) =>
  request('GET', '/sync/changes?limit=' + limit + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));

// ---------- фото (скачивание только с авторизацией) ----------
export async function fetchPhotoDataUri(fileUrl, thumbnail = false) {
  // fileUrl с сервера приходит от корня сайта (/api/v1/...), baseUrl уже содержит /api/v1
  let url;
  if (fileUrl.startsWith('http')) url = fileUrl;
  else if (fileUrl.startsWith('/api/')) url = baseUrl.replace(/\/api\/v1$/, '') + fileUrl;
  else url = baseUrl + (fileUrl.startsWith('/') ? '' : '/') + fileUrl;
  if (thumbnail && !url.includes('thumbnail=')) url += (url.includes('?') ? '&' : '?') + 'thumbnail=true';
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + (tokens ? tokens.accessToken : '') } });
  if (res.status === 401 && tokens && tokens.refreshToken && (await tryRefresh())) {
    return fetchPhotoDataUri(fileUrl, thumbnail);
  }
  if (!res.ok) throw await parseError(res);
  const type = res.headers.get('content-type') || 'image/webp';
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  }
  return 'data:' + type + ';base64,' + btoa(bin);
}

// ---------- утилиты ----------
export function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Адаптер под UI приложения: photos = массив фотоотчётов (объекты с fileUrl/thumbnailUrl).
export function toUiRequest(r) {
  return { ...r, photos: r.photoReports || [], photoReport: (r.events || []).filter((e) => e.eventType === 'request.completed').map((e) => (e.details && e.details.comment) || '').filter(Boolean).join('\n') };
}

// ---------- пользователи (только admin; контракт api.md) ----------
export const getUsers = () => request('GET', '/users').then((d) => d.items || []);

export const createUser = ({ username, password, displayName, role, tenantId }) =>
  request('POST', '/users', { body: { username, password, displayName, role, tenantId: tenantId || null } });

export default {
  ApiError, configure, loadSavedSession, getBaseUrl, getCurrentUser, hasSession, clearSession,
  login, logout, me,
  getTenants, createTenant, setTenantActive, getCategories, createCategory, setCategoryActive,
  getRequests, getRequest, createRequest, assignRequest, addPhotos, completeRequest, reopenRequest, deleteRequest,
  getSummary, syncChanges, fetchPhotoDataUri, uuid, toUiRequest, getUsers, createUser,
};
