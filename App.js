import React, { useState, useEffect } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Alert, ActivityIndicator, ScrollView, TextInput, Image, Switch, Modal, KeyboardAvoidingView, Platform, Dimensions } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import api from './api';

const DEFAULT_API_URL = 'https://cdn.ekiwoki.ru/api/v1';
const LEGACY_API_URL = 'http://192.168.0.102:8000/api/v1';
// Секретный логин на экране входа: открывает настройки API (шестерёнка скрыта от обычных пользователей).
const SETTINGS_LOGIN = 'setup';
const KEY_SETTINGS_UNLOCKED = '@max_settings_unlocked';
const DEFAULT_ADMIN_PASSWORD = 'admin';
const KEY_USERS = '@max_users';
const KEY_TENANTS = '@max_tenants';
const KEY_CATEGORIES = '@max_categories';
const KEY_REQUESTS = '@max_requests';
const KEY_CURRENT_USER = '@max_current_user';
const KEY_API_URL = '@max_api_url';
const KEY_MODE = '@max_mode';

const generateId = () => Date.now().toString(36) + Math.random().toString(36).substr(2);
async function storageGet(key, def) { const v = await AsyncStorage.getItem(key); return v ? JSON.parse(v) : def; }
async function storageSet(key, val) { await AsyncStorage.setItem(key, JSON.stringify(val)); }

async function initializeApp() {
  const users = await storageGet(KEY_USERS, null);
  if (!users) {
    await storageSet(KEY_USERS, [{ id: generateId(), username: 'admin', password: DEFAULT_ADMIN_PASSWORD, displayName: 'Администратор', role: 'admin', tenantId: null }]);
    await storageSet(KEY_TENANTS, []);
    await storageSet(KEY_CATEGORIES, []);
    await storageSet(KEY_REQUESTS, []);
  }
}

// ---------- локальный режим (без сервера) ----------
const local = {
  login: async (u, p) => { const users = await storageGet(KEY_USERS, []); const user = users.find(x => x.username === u && x.password === p); if (!user) throw new Error('Неверный логин или пароль'); return user; },
  getUsers: () => storageGet(KEY_USERS, []),
  getTenants: () => storageGet(KEY_TENANTS, []),
  getCategories: () => storageGet(KEY_CATEGORIES, []),
  getRequests: () => storageGet(KEY_REQUESTS, []),
  createUser: async (d) => { const users = await storageGet(KEY_USERS, []); if (users.find(u => u.username === d.username)) throw new Error('Пользователь уже существует'); const nu = { id: generateId(), username: d.username, password: d.password, displayName: d.displayName, role: d.role, tenantId: d.tenantId || null }; users.push(nu); await storageSet(KEY_USERS, users); return nu; },
  deleteUser: async (id) => { const users = await storageGet(KEY_USERS, []); await storageSet(KEY_USERS, users.filter(u => u.id !== id)); },
  createTenant: async (d) => { const t = await storageGet(KEY_TENANTS, []); const nt = { id: generateId(), name: d.name, floor: d.floor, isActive: true }; t.push(nt); await storageSet(KEY_TENANTS, t); return nt; },
  deleteTenant: async (id) => { const t = await storageGet(KEY_TENANTS, []); await storageSet(KEY_TENANTS, t.filter(x => x.id !== id)); },
  createCategory: async (name) => { const c = await storageGet(KEY_CATEGORIES, []); const nc = { id: generateId(), name, isActive: true }; c.push(nc); await storageSet(KEY_CATEGORIES, c); return nc; },
  deleteCategory: async (id) => { const c = await storageGet(KEY_CATEGORIES, []); await storageSet(KEY_CATEGORIES, c.filter(x => x.id !== id)); },
  createRequest: async (d) => { const r = await storageGet(KEY_REQUESTS, []); const nr = { id: generateId(), tenantId: d.tenantId, categoryId: d.categoryId, comment: d.comment || '', status: 'new', assignedTo: null, assignedToName: null, photoReport: null, photos: [], createdAt: new Date().toISOString(), completedAt: null }; r.unshift(nr); await storageSet(KEY_REQUESTS, r); return nr; },
  assignRequest: async (id, uid, uname) => { const r = await storageGet(KEY_REQUESTS, []); await storageSet(KEY_REQUESTS, r.map(x => x.id === id ? { ...x, status: 'in_progress', assignedTo: uid, assignedToName: uname } : x)); },
  completeRequest: async (id, photos, comment) => { const r = await storageGet(KEY_REQUESTS, []); await storageSet(KEY_REQUESTS, r.map(x => x.id === id ? { ...x, status: 'done', completedAt: new Date().toISOString(), photoReport: comment || '', photos: photos || [] } : x)); },
};

// ---------- режим API (настоящий сервер) ----------
const apiStore = {
  login: (u, p) => api.login(u, p),
  // /users доступен только админу; для остальных ролей список не нужен — молча пусто.
  getUsers: async () => { const u = api.getCurrentUser(); return u && u.role === 'admin' ? api.getUsers() : []; },
  getTenants: () => api.getTenants(),
  getCategories: () => api.getCategories(),
  getRequests: async () => (await api.getRequests({ limit: 100 })).items.map(api.toUiRequest),
  createUser: (d) => api.createUser(d),
  createTenant: (d) => api.createTenant(d.name, d.floor),
  deleteTenant: (id) => api.setTenantActive(id, false),
  createCategory: (name) => api.createCategory(name),
  deleteCategory: (id) => api.setCategoryActive(id, false),
  createRequest: (d) => api.createRequest(d),
  assignRequest: (id) => api.assignRequest(id),
  completeRequest: (id, photos, comment) => api.completeRequest(id, (photos || []).map((uri, i) => ({ uri, name: 'photo' + (i + 1) + '.jpg', type: 'image/jpeg' })), comment),
};

export default function App() {
  const [loading, setLoading] = useState(true);
  const [screen, setScreen] = useState('login');
  const [currentUser, setCurrentUser] = useState(null);
  const [apiUrl, setApiUrl] = useState(DEFAULT_API_URL);
  const [mode, setMode] = useState('local');
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [tenants, setTenants] = useState([]);
  const [categories, setCategories] = useState([]);
  const [requests, setRequests] = useState([]);
  const [users, setUsers] = useState([]);
  const [selectedTenant, setSelectedTenant] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [comment, setComment] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [adminTab, setAdminTab] = useState('users');
  const [newUser, setNewUser] = useState({ username: '', password: '', displayName: '', role: 'tenant', tenantId: '' });
  const [newTenant, setNewTenant] = useState({ name: '', floor: '' });
  const [newCategoryName, setNewCategoryName] = useState('');
  const [photoRequestId, setPhotoRequestId] = useState(null);
  const [photoReportComment, setPhotoReportComment] = useState('');
  const [selectedPhotos, setSelectedPhotos] = useState([]);
  const [viewRequest, setViewRequest] = useState(null);
  const [detailPhotos, setDetailPhotos] = useState([]);
  const [detailPhotosLoading, setDetailPhotosLoading] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsUnlocked, setSettingsUnlocked] = useState(false);
  const [tempApiUrl, setTempApiUrl] = useState(DEFAULT_API_URL);
  const [pendingCrid, setPendingCrid] = useState(null);
  const [viewerPhotos, setViewerPhotos] = useState([]);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [viewerUri, setViewerUri] = useState(null);
  const [viewerLoading, setViewerLoading] = useState(false);

  const store = mode === 'api' ? apiStore : local;

  useEffect(() => { init(); }, []);

  async function refreshDataWith(m) {
    const s = m === 'api' ? apiStore : local;
    const [t, c, r, u] = await Promise.all([s.getTenants(), s.getCategories(), s.getRequests(), s.getUsers()]);
    setTenants(t); setCategories(c); setRequests(r); setUsers(u);
  }
  async function refreshData() { await refreshDataWith(mode); }

  async function init() {
    await initializeApp();
    let savedUrl = await storageGet(KEY_API_URL, DEFAULT_API_URL);
    // Старый домашний сервер заменён публичным — переносим сохранённый адрес автоматически.
    if (savedUrl === LEGACY_API_URL) { savedUrl = DEFAULT_API_URL; await storageSet(KEY_API_URL, savedUrl); }
    setApiUrl(savedUrl); setTempApiUrl(savedUrl);
    setSettingsUnlocked(await storageGet(KEY_SETTINGS_UNLOCKED, false));
    const m = await storageGet(KEY_MODE, 'local');
    setMode(m);
    if (m === 'api') {
      await api.configure(savedUrl);
      const sess = await api.loadSavedSession();
      if (sess.hasSession) {
        try {
          const u = await api.me();
          setCurrentUser(u); await refreshDataWith('api'); setScreen('home');
        } catch (e) { await api.clearSession(); }
      }
    } else {
      const savedUser = await storageGet(KEY_CURRENT_USER, null);
      if (savedUser) { setCurrentUser(savedUser); await refreshDataWith('local'); setScreen('home'); }
    }
    setLoading(false);
  }

  function forceLogin(msg) {
    setCurrentUser(null); setScreen('login');
    if (msg) Alert.alert('Сессия', msg);
  }
  function handleApiFail(e) {
    if (e && e.code === 'SESSION_EXPIRED') { forceLogin('Сессия истекла — войдите снова'); return; }
    Alert.alert('Ошибка', (e && e.message) || 'Неизвестная ошибка');
  }

  async function handleLogin() {
    // Секретный вход в настройки: логин setup (пароль любой) открывает шестерёнку на этом устройстве.
    if (loginForm.username.trim().toLowerCase() === SETTINGS_LOGIN) {
      await storageSet(KEY_SETTINGS_UNLOCKED, true);
      setSettingsUnlocked(true);
      setLoginForm({ username: '', password: '' });
      openSettings();
      return;
    }
    if (!loginForm.username || !loginForm.password) { Alert.alert('Ошибка', 'Введите логин и пароль'); return; }
    setIsLoggingIn(true);
    try {
      const user = await store.login(loginForm.username, loginForm.password);
      setCurrentUser(user);
      if (mode === 'local') await storageSet(KEY_CURRENT_USER, user);
      await refreshData(); setScreen('home');
    } catch (e) { handleApiFail(e); } finally { setIsLoggingIn(false); }
  }

  async function handleLogout() {
    if (mode === 'api') await api.logout();
    await AsyncStorage.removeItem(KEY_CURRENT_USER);
    setCurrentUser(null); setLoginForm({ username: '', password: '' }); setScreen('login');
  }

  function openSettings() { setTempApiUrl(apiUrl); setSettingsOpen(true); }
  async function saveSettings() {
    let n = tempApiUrl.trim().replace(/\/+$/, '');
    if (n && !/^https?:\/\//i.test(n)) { Alert.alert('Ошибка', 'Адрес должен начинаться с http:// или https://'); return; }
    if (n && !n.endsWith('/api/v1')) n += '/api/v1';
    await storageSet(KEY_API_URL, n); setApiUrl(n);
    if (mode === 'api') await api.configure(n);
    setSettingsOpen(false); Alert.alert('Сохранено', 'Настройки API обновлены');
  }
  async function toggleMode() {
    const m = mode === 'local' ? 'api' : 'local';
    await storageSet(KEY_MODE, m); setMode(m);
    if (m === 'api') {
      await api.configure(apiUrl);
      const sess = await api.loadSavedSession();
      if (sess.hasSession) {
        try {
          const u = await api.me();
          setCurrentUser(u); await refreshDataWith('api'); setScreen('home');
          Alert.alert('Режим API', 'Подключено к серверу ' + apiUrl);
          return;
        } catch (e) { await api.clearSession(); }
      }
      setCurrentUser(null); setScreen('login');
      Alert.alert('Режим API', 'Войдите логином и паролем, которые выдал администратор');
    } else {
      try { await api.logout(); } catch (e) { /* ignore */ }
      const savedUser = await storageGet(KEY_CURRENT_USER, null);
      setCurrentUser(savedUser);
      if (savedUser) { await refreshDataWith('local'); setScreen('home'); } else setScreen('login');
    }
  }

  function openCreateRequest() {
    if (currentUser?.role === 'tenant') { const t = tenants.find(x => x.id === currentUser.tenantId); setSelectedTenant(t || null); }
    else { setSelectedTenant(null); }
    setSelectedCategory(null); setComment(''); setPendingCrid(null); setScreen('create_request');
  }

  async function handleCreateUser() {
    if (!newUser.username || !newUser.password || !newUser.displayName) { Alert.alert('Ошибка', 'Заполните все поля'); return; }
    if (mode === 'api' && newUser.password.length < 12) { Alert.alert('Ошибка', 'Пароль на сервере — минимум 12 символов'); return; }
    if (newUser.role === 'tenant' && !newUser.tenantId) { Alert.alert('Ошибка', 'Выберите магазин'); return; }
    try { await store.createUser(newUser); Alert.alert('Успех', `Пользователь "${newUser.username}" создан`); setNewUser({ username: '', password: '', displayName: '', role: 'tenant', tenantId: '' }); await refreshData(); } catch (e) { handleApiFail(e); }
  }
  async function handleDeleteUser(id) { Alert.alert('Удалить?', 'Нельзя отменить', [{ text: 'Отмена', style: 'cancel' }, { text: 'Удалить', style: 'destructive', onPress: async () => { await local.deleteUser(id); await refreshData(); } }]); }
  async function handleCreateTenant() {
    if (!newTenant.name || !newTenant.floor) { Alert.alert('Ошибка', 'Заполните поля'); return; }
    try { await store.createTenant(newTenant); Alert.alert('Успех', 'Магазин добавлен'); setNewTenant({ name: '', floor: '' }); await refreshData(); } catch (e) { handleApiFail(e); }
  }
  async function handleDeleteTenant(id) { Alert.alert(mode === 'api' ? 'Деактивировать магазин?' : 'Удалить магазин?', [{ text: 'Отмена', style: 'cancel' }, { text: 'Да', style: 'destructive', onPress: async () => { try { await store.deleteTenant(id); await refreshData(); } catch (e) { handleApiFail(e); } } }]); }
  async function handleCreateCategory() {
    if (!newCategoryName.trim()) { Alert.alert('Ошибка', 'Введите название'); return; }
    try { await store.createCategory(newCategoryName.trim()); Alert.alert('Успех', 'Категория добавлена'); setNewCategoryName(''); await refreshData(); } catch (e) { handleApiFail(e); }
  }
  async function handleDeleteCategory(id) { Alert.alert(mode === 'api' ? 'Деактивировать категорию?' : 'Удалить категорию?', [{ text: 'Отмена', style: 'cancel' }, { text: 'Да', style: 'destructive', onPress: async () => { try { await store.deleteCategory(id); await refreshData(); } catch (e) { handleApiFail(e); } } }]); }

  async function handleSubmitRequest() {
    if (!selectedTenant || !selectedCategory) { Alert.alert('Ошибка', 'Выберите магазин и категорию'); return; }
    setIsSubmitting(true);
    const crid = pendingCrid || api.uuid();
    setPendingCrid(crid);
    try {
      await store.createRequest({ tenantId: selectedTenant.id, categoryId: selectedCategory.id, comment, clientRequestId: crid });
      setPendingCrid(null);
      Alert.alert('Успех', 'Заявка создана!'); setComment(''); await refreshData(); setScreen('home');
    } catch (e) { handleApiFail(e); } finally { setIsSubmitting(false); }
  }
  async function handleAssignRequest(id) {
    try { await store.assignRequest(id, currentUser.id, currentUser.displayName); Alert.alert('Успех', 'Заявка взята в работу'); await refreshData(); } catch (e) { handleApiFail(e); }
  }
  function openPhotoReport(id) { setPhotoRequestId(id); setPhotoReportComment(''); setSelectedPhotos([]); setScreen('photo_report'); }
  async function pickImage() { if (selectedPhotos.length >= 3) { Alert.alert('Лимит', 'Максимум 3 фото'); return; } const p = await ImagePicker.requestMediaLibraryPermissionsAsync(); if (!p.granted) { Alert.alert('Ошибка', 'Нужен доступ к галерее'); return; } const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, allowsEditing: true, quality: 0.5 }); if (!r.canceled && r.assets[0]) setSelectedPhotos([...selectedPhotos, r.assets[0].uri]); }
  async function takePhoto() { if (selectedPhotos.length >= 3) { Alert.alert('Лимит', 'Максимум 3 фото'); return; } const p = await ImagePicker.requestCameraPermissionsAsync(); if (!p.granted) { Alert.alert('Ошибка', 'Нужен доступ к камере'); return; } const r = await ImagePicker.launchCameraAsync({ allowsEditing: true, quality: 0.5 }); if (!r.canceled && r.assets[0]) setSelectedPhotos([...selectedPhotos, r.assets[0].uri]); }
  function removePhoto(i) { setSelectedPhotos(selectedPhotos.filter((_, idx) => idx !== i)); }
  async function handleCompleteWithReport() {
    if (selectedPhotos.length === 0) { Alert.alert('Ошибка', 'Добавьте хотя бы одно фото'); return; }
    try {
      await store.completeRequest(photoRequestId, selectedPhotos, photoReportComment);
      Alert.alert('Успех', 'Заявка завершена!'); setPhotoRequestId(null); setSelectedPhotos([]); setPhotoReportComment(''); await refreshData(); setScreen('master_requests');
    } catch (e) { handleApiFail(e); }
  }

  async function openRequestDetail(req) {
    setViewRequest(req); setScreen('request_detail');
    if (mode === 'api' && req.photos && req.photos.length && typeof req.photos[0] !== 'string') {
      setDetailPhotosLoading(true); setDetailPhotos([]);
      try {
        const uris = [];
        for (const p of req.photos) { uris.push(await api.fetchPhotoDataUri(p.thumbnailUrl || p.fileUrl, true)); }
        setDetailPhotos(uris);
      } catch (e) { handleApiFail(e); }
      finally { setDetailPhotosLoading(false); }
    } else {
      setDetailPhotos(req.photos || []);
    }
  }
  async function handleDeleteRequest(id) {
    Alert.alert('Удалить заявку?', 'Нельзя отменить', [{ text: 'Отмена', style: 'cancel' }, { text: 'Удалить', style: 'destructive', onPress: async () => {
      try { await api.deleteRequest(id); setViewRequest(null); await refreshData(); setScreen('my_requests'); } catch (e) { handleApiFail(e); }
    } }]);
  }
  function getTenantName(id) { const t = tenants.find(x => x.id === id); return t ? `${t.name} (${t.floor})` : 'Неизвестно'; }
  function getCategoryName(id) { const c = categories.find(x => x.id === id); return c ? c.name : 'Неизвестно'; }
  function formatDate(iso) { if (!iso) return ''; return new Date(iso).toLocaleString('ru-RU'); }
  function getRoleName(r) { return { admin: 'Администратор', tenant: 'Арендатор', master: 'Мастер', director: 'Директор' }[r] || r; }

  // JSX-переменные, а не компоненты: вложенные компоненты пересоздаются каждый рендер,
  // из-за чего окно настроек слетало при каждом введённом символе.
  const gearJsx = settingsUnlocked ? (
    <TouchableOpacity style={styles.gear} onPress={openSettings}>
      <Text style={styles.gearIcon}>⚙️</Text>
    </TouchableOpacity>
  ) : null;

  async function hideSettings() {
    await storageSet(KEY_SETTINGS_UNLOCKED, false);
    setSettingsUnlocked(false);
    setSettingsOpen(false);
  }

  const settingsModalJsx = (
    <Modal visible={settingsOpen} animationType="slide" transparent={true} onRequestClose={() => setSettingsOpen(false)}>
      <View style={styles.modalOverlay}>
        <View style={styles.modalBox}>
          <Text style={styles.modalTitle}>Настройки API</Text>
          <Text style={styles.modalLabel}>Адрес сервера:</Text>
          <TextInput style={styles.modalInput} value={tempApiUrl} onChangeText={setTempApiUrl} autoCapitalize="none" autoCorrect={false} placeholder="https://cdn.ekiwoki.ru/api/v1" />
          <View style={styles.modeRow}>
            <Text style={styles.modeLabel}>Режим: {mode === 'local' ? 'Локальный (без сервера)' : 'API (сервер)'}</Text>
            <Switch value={mode === 'api'} onValueChange={toggleMode} />
          </View>
          <TouchableOpacity style={styles.primaryBtn} onPress={saveSettings}><Text style={styles.primaryBtnText}>СОХРАНИТЬ</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => setSettingsOpen(false)}><Text style={styles.secondaryBtnText}>Закрыть</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={hideSettings}><Text style={styles.secondaryBtnText}>Скрыть настройки с устройства</Text></TouchableOpacity>
        </View>
      </View>
    </Modal>
  );

  // Полноэкранный просмотр фото: тап по миниатюре открывает оригинал с сервера.
  async function openPhotoViewer(index) {
    setViewerPhotos(detailPhotos);
    setViewerIndex(index);
    setViewerUri(null);
    const req = viewRequest;
    if (mode === 'api' && req && req.photos && req.photos.length && typeof req.photos[0] !== 'string') {
      setViewerLoading(true);
      try {
        const p = req.photos[index];
        setViewerUri(await api.fetchPhotoDataUri(p.fileUrl || p.thumbnailUrl, false));
      } catch (e) { handleApiFail(e); }
      finally { setViewerLoading(false); }
    } else {
      setViewerUri(detailPhotos[index]);
    }
  }
  function viewerStep(d) {
    const n = viewerPhotos.length;
    if (!n) return;
    openPhotoViewer((viewerIndex + d + n) % n);
  }
  const screenW = Dimensions.get('window').width;
  const screenH = Dimensions.get('window').height;
  const photoViewerJsx = (
    <Modal visible={viewerPhotos.length > 0} animationType="fade" transparent={true} onRequestClose={() => setViewerPhotos([])}>
      <View style={styles.viewerOverlay}>
        <View style={styles.viewerTopBar}>
          <Text style={styles.viewerCounter}>{viewerIndex + 1} / {viewerPhotos.length}</Text>
          <TouchableOpacity style={styles.viewerClose} onPress={() => setViewerPhotos([])}><Text style={styles.viewerCloseText}>✕ Закрыть</Text></TouchableOpacity>
        </View>
        {viewerLoading ? (
          <View style={styles.viewerCenter}><ActivityIndicator size="large" color="#fff" /><Text style={styles.viewerLoadingText}>Загрузка оригинала...</Text></View>
        ) : viewerUri ? (
          <ScrollView style={{ width: screenW }} contentContainerStyle={styles.viewerScroll} minimumZoomScale={1} maximumZoomScale={5} centerContent={true}>
            <Image source={{ uri: viewerUri }} style={{ width: screenW, height: screenH * 0.75 }} resizeMode="contain" />
          </ScrollView>
        ) : (
          <View style={styles.viewerCenter}><Text style={styles.viewerLoadingText}>Не удалось загрузить фото</Text></View>
        )}
        {viewerPhotos.length > 1 && (
          <View style={styles.viewerNav}>
            <TouchableOpacity style={styles.viewerNavBtn} onPress={() => viewerStep(-1)}><Text style={styles.viewerNavText}>← Пред.</Text></TouchableOpacity>
            <TouchableOpacity style={styles.viewerNavBtn} onPress={() => viewerStep(1)}><Text style={styles.viewerNavText}>След. →</Text></TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );

  if (loading) return (<View style={styles.loadingContainer}><ActivityIndicator size="large" color="#ff5722" /><Text style={styles.loadingText}>Загрузка...</Text></View>);

  // ЭКРАН ВХОДА
  if (screen === 'login') {
    return (
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {gearJsx}
        <ScrollView style={styles.container} contentContainerStyle={styles.loginContent}>
          <Text style={styles.logo}>МАКСИМУМ</Text>
          <Text style={styles.subtitle}>Операции</Text>
          <TextInput style={styles.input} placeholder="Логин" placeholderTextColor="#555" value={loginForm.username} onChangeText={(t) => setLoginForm({ ...loginForm, username: t })} autoCapitalize="none" />
          <TextInput style={styles.input} placeholder="Пароль" placeholderTextColor="#555" secureTextEntry value={loginForm.password} onChangeText={(t) => setLoginForm({ ...loginForm, password: t })} />
          <TouchableOpacity style={styles.primaryBtn} onPress={handleLogin} disabled={isLoggingIn}>{isLoggingIn ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>ВОЙТИ</Text>}</TouchableOpacity>
          <Text style={styles.hint}>{mode === 'local' ? `Первый вход: admin / ${DEFAULT_ADMIN_PASSWORD}` : 'Логин и пароль выдаёт администратор'}</Text>
          <Text style={styles.modeTag}>Режим: {mode === 'local' ? 'Локальный' : 'API'}</Text>
        </ScrollView>
        {settingsModalJsx}
      </KeyboardAvoidingView>
    );
  }

  // ГЛАВНЫЙ
  if (screen === 'home') {
    const canCreate = mode === 'api' ? currentUser?.role === 'tenant' : (currentUser?.role === 'tenant' || currentUser?.role === 'admin' || currentUser?.role === 'director');
    return (
      <View style={styles.container}>
        {gearJsx}
        <ScrollView style={styles.container} contentContainerStyle={styles.content}>
          <Text style={styles.welcome}>Привет, {currentUser?.displayName}!</Text>
          <Text style={styles.role}>Роль: {getRoleName(currentUser?.role)}{mode === 'api' ? ' · сервер' : ' · локально'}</Text>
          {canCreate && (<TouchableOpacity style={styles.primaryBtn} onPress={openCreateRequest}><Text style={styles.primaryBtnText}>📝 Создать заявку</Text></TouchableOpacity>)}
          {currentUser?.role === 'master' && (<TouchableOpacity style={styles.primaryBtn} onPress={() => setScreen('master_requests')}><Text style={styles.primaryBtnText}>🔧 Заявки в работе</Text></TouchableOpacity>)}
          {(currentUser?.role === 'director' || currentUser?.role === 'admin') && (<TouchableOpacity style={styles.primaryBtn} onPress={() => setScreen('dashboard')}><Text style={styles.primaryBtnText}>📊 Сводка</Text></TouchableOpacity>)}
          {currentUser?.role === 'admin' && (<TouchableOpacity style={styles.secondaryBtn} onPress={() => setScreen('admin')}><Text style={styles.secondaryBtnText}>⚙️ Админ-панель</Text></TouchableOpacity>)}
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => setScreen('my_requests')}><Text style={styles.secondaryBtnText}>📋 Мои заявки</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={async () => { try { await refreshData(); Alert.alert('Обновлено', 'Данные загружены'); } catch (e) { handleApiFail(e); } }}><Text style={styles.secondaryBtnText}>🔄 Обновить данные</Text></TouchableOpacity>
          <TouchableOpacity style={styles.dangerBtn} onPress={handleLogout}><Text style={styles.dangerBtnText}>Выйти</Text></TouchableOpacity>
        </ScrollView>
        {settingsModalJsx}
      </View>
    );
  }

  // АДМИН-ПАНЕЛЬ
  if (screen === 'admin') {
    return (
      <ScrollView style={styles.container}><View style={styles.content}>
        <TouchableOpacity onPress={() => setScreen('home')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
        <Text style={styles.title}>Админ-панель</Text>
        <View style={styles.tabs}>
          {['users', 'tenants', 'categories'].map(tab => (<TouchableOpacity key={tab} style={[styles.tab, adminTab === tab && styles.tabActive]} onPress={() => setAdminTab(tab)}><Text style={[styles.tabText, adminTab === tab && styles.tabTextActive]}>{tab === 'users' ? 'Пользователи' : tab === 'tenants' ? 'Магазины' : 'Категории'}</Text></TouchableOpacity>))}
        </View>
        {adminTab === 'users' && (<View>
          {mode === 'api' && (<View style={styles.infoBox}><Text style={styles.infoText}>Пароль — от 12 символов. Для арендатора сначала создайте магазин (вкладка «Магазины»), затем выберите его здесь. Администраторов создаёт оператор сервера.</Text></View>)}
          <Text style={styles.sectionTitle}>Создать пользователя</Text>
          <TextInput style={styles.input} placeholder="Логин" placeholderTextColor="#555" value={newUser.username} onChangeText={(t) => setNewUser({ ...newUser, username: t })} autoCapitalize="none" />
          <TextInput style={styles.input} placeholder={mode === 'api' ? 'Пароль (минимум 12 символов)' : 'Пароль'} placeholderTextColor="#555" secureTextEntry value={newUser.password} onChangeText={(t) => setNewUser({ ...newUser, password: t })} />
          <TextInput style={styles.input} placeholder="Имя" placeholderTextColor="#555" value={newUser.displayName} onChangeText={(t) => setNewUser({ ...newUser, displayName: t })} />
          <Text style={styles.label}>Роль:</Text>
          <View style={styles.options}>{(mode === 'api' ? ['tenant', 'master', 'director'] : ['tenant', 'master', 'director', 'admin']).map(r => (<TouchableOpacity key={r} style={[styles.opt, newUser.role === r && styles.optSel]} onPress={() => setNewUser({ ...newUser, role: r })}><Text style={[styles.optText, newUser.role === r && styles.optTextSel]}>{getRoleName(r)}</Text></TouchableOpacity>))}</View>
          {newUser.role === 'tenant' && (<View><Text style={styles.label}>Магазин:</Text>{tenants.length === 0 ? <Text style={styles.empty}>Сначала создайте магазины</Text> : tenants.map(t => (<TouchableOpacity key={t.id} style={[styles.opt, newUser.tenantId === t.id && styles.optSel]} onPress={() => setNewUser({ ...newUser, tenantId: t.id })}><Text style={[styles.optText, newUser.tenantId === t.id && styles.optTextSel]}>{t.name} ({t.floor})</Text></TouchableOpacity>))}</View>)}
          <TouchableOpacity style={styles.primaryBtn} onPress={handleCreateUser}><Text style={styles.primaryBtnText}>СОЗДАТЬ ПОЛЬЗОВАТЕЛЯ</Text></TouchableOpacity>
          <Text style={styles.sectionTitle}>Список пользователей</Text>
          {users.length === 0 ? <Text style={styles.empty}>Нет пользователей</Text> : users.map(u => (<View key={u.id} style={styles.card}><View style={styles.cardHeader}><Text style={styles.cardTitle}>{u.displayName}</Text><Text style={styles.roleBadge}>{getRoleName(u.role)}</Text></View><Text style={styles.cardText}>Логин: {u.username}</Text>{u.tenantId && <Text style={styles.cardText}>Магазин: {getTenantName(u.tenantId)}</Text>}{mode === 'local' && u.username !== 'admin' && (<TouchableOpacity style={styles.deleteBtn} onPress={() => handleDeleteUser(u.id)}><Text style={styles.deleteText}>Удалить</Text></TouchableOpacity>)}</View>))}
        </View>)}
        {adminTab === 'tenants' && (<View>
          <Text style={styles.sectionTitle}>Добавить магазин</Text>
          <TextInput style={styles.input} placeholder="Название" placeholderTextColor="#555" value={newTenant.name} onChangeText={(t) => setNewTenant({ ...newTenant, name: t })} />
          <TextInput style={styles.input} placeholder="Этаж (напр. 1 этаж)" placeholderTextColor="#555" value={newTenant.floor} onChangeText={(t) => setNewTenant({ ...newTenant, floor: t })} />
          <TouchableOpacity style={styles.primaryBtn} onPress={handleCreateTenant}><Text style={styles.primaryBtnText}>ДОБАВИТЬ МАГАЗИН</Text></TouchableOpacity>
          <Text style={styles.sectionTitle}>Список магазинов</Text>
          {tenants.length === 0 ? <Text style={styles.empty}>Нет магазинов</Text> : tenants.map(t => (<View key={t.id} style={styles.card}><View style={styles.cardHeader}><Text style={styles.cardTitle}>{t.name}</Text><TouchableOpacity style={styles.deleteBtn} onPress={() => handleDeleteTenant(t.id)}><Text style={styles.deleteText}>{mode === 'api' ? 'Деактивировать' : 'Удалить'}</Text></TouchableOpacity></View><Text style={styles.cardText}>Этаж: {t.floor}</Text></View>))}
        </View>)}
        {adminTab === 'categories' && (<View>
          <Text style={styles.sectionTitle}>Добавить категорию</Text>
          <TextInput style={styles.input} placeholder="Название категории" placeholderTextColor="#555" value={newCategoryName} onChangeText={setNewCategoryName} />
          <TouchableOpacity style={styles.primaryBtn} onPress={handleCreateCategory}><Text style={styles.primaryBtnText}>ДОБАВИТЬ КАТЕГОРИЮ</Text></TouchableOpacity>
          <Text style={styles.sectionTitle}>Список категорий</Text>
          {categories.length === 0 ? <Text style={styles.empty}>Нет категорий</Text> : categories.map(c => (<View key={c.id} style={styles.card}><View style={styles.cardHeader}><Text style={styles.cardTitle}>{c.name}</Text><TouchableOpacity style={styles.deleteBtn} onPress={() => handleDeleteCategory(c.id)}><Text style={styles.deleteText}>{mode === 'api' ? 'Деактивировать' : 'Удалить'}</Text></TouchableOpacity></View></View>))}
        </View>)}
      </View></ScrollView>
    );
  }

  // СОЗДАНИЕ ЗАЯВКИ
  if (screen === 'create_request') {
    const isTenant = currentUser?.role === 'tenant';
    return (
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView style={styles.container}><View style={styles.content}>
          <TouchableOpacity onPress={() => setScreen('home')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
          <Text style={styles.title}>Новая заявка</Text>
          <Text style={styles.label}>Магазин:</Text>
          {isTenant ? (<View style={styles.autoFloorBox}><Text style={styles.autoFloorText}>{selectedTenant ? `${selectedTenant.name} (${selectedTenant.floor})` : 'Магазин не назначен'}</Text></View>) : (tenants.length === 0 ? <Text style={styles.empty}>Нет магазинов</Text> : tenants.map(t => (<TouchableOpacity key={t.id} style={[styles.opt, selectedTenant?.id === t.id && styles.optSel]} onPress={() => setSelectedTenant(t)}><Text style={[styles.optText, selectedTenant?.id === t.id && styles.optTextSel]}>{t.name} ({t.floor})</Text></TouchableOpacity>)))}
          <Text style={styles.label}>Категория:</Text>
          {categories.length === 0 ? <Text style={styles.empty}>Нет категорий</Text> : categories.map(c => (<TouchableOpacity key={c.id} style={[styles.opt, selectedCategory?.id === c.id && styles.optSel]} onPress={() => setSelectedCategory(c)}><Text style={[styles.optText, selectedCategory?.id === c.id && styles.optTextSel]}>{c.name}</Text></TouchableOpacity>))}
          <Text style={styles.label}>Комментарий:</Text>
          <TextInput style={styles.textArea} placeholder="Опишите проблему..." placeholderTextColor="#555" multiline numberOfLines={4} value={comment} onChangeText={setComment} />
          <TouchableOpacity style={styles.primaryBtn} onPress={handleSubmitRequest} disabled={isSubmitting}>{isSubmitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>СОЗДАТЬ ЗАЯВКУ</Text>}</TouchableOpacity>
        </View></ScrollView>
      </KeyboardAvoidingView>
    );
  }

  // ЗАЯВКИ МАСТЕРА
  if (screen === 'master_requests') {
    const active = requests.filter(r => r.status === 'new' || (r.status === 'in_progress' && r.assignedTo === currentUser?.id));
    return (
      <ScrollView style={styles.container}><View style={styles.content}>
        <TouchableOpacity onPress={() => setScreen('home')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
        <Text style={styles.title}>Мои заявки ({active.length})</Text>
        {active.length === 0 ? <Text style={styles.empty}>Нет активных заявок</Text> : active.map(req => (
          <TouchableOpacity key={req.id} style={styles.card} onPress={() => openRequestDetail(req)}>
            <View style={styles.cardHeader}><Text style={styles.cardTitle}>{getTenantName(req.tenantId)}</Text><Text style={[styles.statusBadge, req.status === 'new' ? styles.statusNew : styles.statusProgress]}>{req.status === 'new' ? 'Новая' : 'В работе'}</Text></View>
            <Text style={styles.cardText}>{getCategoryName(req.categoryId)}</Text>
            {req.comment ? <Text style={styles.cardComment}>{req.comment}</Text> : null}
            <Text style={styles.cardDate}>{formatDate(req.createdAt)}</Text>
            {req.status === 'new' ? (<TouchableOpacity style={styles.primaryBtn} onPress={() => handleAssignRequest(req.id)}><Text style={styles.primaryBtnText}>ВЗЯТЬ В РАБОТУ</Text></TouchableOpacity>) : (<TouchableOpacity style={styles.successBtn} onPress={() => openPhotoReport(req.id)}><Text style={styles.successBtnText}>ЗАВЕРШИТЬ С ФОТООТЧЁТОМ</Text></TouchableOpacity>)}
          </TouchableOpacity>
        ))}
      </View></ScrollView>
    );
  }

  // ФОТООТЧЁТ
  if (screen === 'photo_report') {
    return (
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView style={styles.container}><View style={styles.content}>
          <TouchableOpacity onPress={() => setScreen('master_requests')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
          <Text style={styles.title}>Фотоотчёт</Text>
          <Text style={styles.subtitle}>Обязательно минимум 1 фото</Text>
          <View style={styles.photoActions}>
            <TouchableOpacity style={styles.photoBtn} onPress={takePhoto}><Text style={styles.photoBtnIcon}>📷</Text><Text style={styles.photoBtnText}>Камера</Text></TouchableOpacity>
            <TouchableOpacity style={styles.photoBtn} onPress={pickImage}><Text style={styles.photoBtnIcon}>🖼️</Text><Text style={styles.photoBtnText}>Галерея</Text></TouchableOpacity>
          </View>
          {selectedPhotos.length > 0 && (<View style={styles.photosGrid}>{selectedPhotos.map((uri, idx) => (<View key={idx} style={styles.photoItem}><Image source={{ uri }} style={styles.photoImage} /><TouchableOpacity style={styles.photoRemove} onPress={() => removePhoto(idx)}><Text style={styles.photoRemoveText}>✕</Text></TouchableOpacity></View>))}</View>)}
          <Text style={styles.label}>Комментарий к отчёту:</Text>
          <TextInput style={styles.textArea} placeholder="Опишите выполненную работу..." placeholderTextColor="#555" multiline numberOfLines={3} value={photoReportComment} onChangeText={setPhotoReportComment} />
          <TouchableOpacity style={styles.successBtn} onPress={handleCompleteWithReport} disabled={selectedPhotos.length === 0}><Text style={styles.successBtnText}>ЗАВЕРШИТЬ РАБОТУ</Text></TouchableOpacity>
        </View></ScrollView>
      </KeyboardAvoidingView>
    );
  }

  // СВОДКА
  if (screen === 'dashboard') {
    const n = requests.filter(r => r.status === 'new').length;
    const p = requests.filter(r => r.status === 'in_progress').length;
    const d = requests.filter(r => r.status === 'done').length;
    return (
      <ScrollView style={styles.container}><View style={styles.content}>
        <TouchableOpacity onPress={() => setScreen('home')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
        <Text style={styles.title}>Сводка</Text>
        <View style={styles.stats}>
          <View style={styles.statBox}><Text style={styles.statNumber}>{requests.length}</Text><Text style={styles.statLabel}>Всего</Text></View>
          <View style={[styles.statBox, styles.statBoxRed]}><Text style={[styles.statNumber, styles.statNumberRed]}>{n}</Text><Text style={styles.statLabel}>Новых</Text></View>
          <View style={[styles.statBox, styles.statBoxYellow]}><Text style={[styles.statNumber, styles.statNumberYellow]}>{p}</Text><Text style={styles.statLabel}>В работе</Text></View>
          <View style={[styles.statBox, styles.statBoxGreen]}><Text style={[styles.statNumber, styles.statNumberGreen]}>{d}</Text><Text style={styles.statLabel}>Выполнено</Text></View>
        </View>
        <Text style={styles.sectionTitle}>Все заявки</Text>
        {requests.length === 0 ? <Text style={styles.empty}>Нет заявок</Text> : requests.slice(0, 30).map(req => (
          <TouchableOpacity key={req.id} style={styles.card} onPress={() => openRequestDetail(req)}>
            <View style={styles.cardHeader}><Text style={styles.cardTitle}>{getTenantName(req.tenantId)}</Text><Text style={[styles.statusBadge, req.status === 'new' ? styles.statusNew : req.status === 'in_progress' ? styles.statusProgress : styles.statusDone]}>{req.status === 'new' ? 'Новая' : req.status === 'in_progress' ? 'В работе' : 'Выполнена'}</Text></View>
            <Text style={styles.cardText}>{getCategoryName(req.categoryId)}</Text>
            {req.comment ? <Text style={styles.cardComment}>{req.comment}</Text> : null}
            {req.photos && req.photos.length > 0 && <Text style={styles.photoReportText}>📸 Фотоотчёт: {req.photos.length} фото</Text>}
            {req.assignedToName && <Text style={styles.cardText}>Мастер: {req.assignedToName}</Text>}
            <Text style={styles.cardDate}>{formatDate(req.createdAt)}</Text>
          </TouchableOpacity>
        ))}
      </View></ScrollView>
    );
  }

  // МОИ ЗАЯВКИ
  if (screen === 'my_requests') {
    let mine = requests;
    if (currentUser?.role === 'tenant') mine = requests.filter(r => r.tenantId === currentUser.tenantId);
    else if (currentUser?.role === 'master') mine = requests.filter(r => r.assignedTo === currentUser.id);
    return (
      <ScrollView style={styles.container}><View style={styles.content}>
        <TouchableOpacity onPress={() => setScreen('home')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
        <Text style={styles.title}>Мои заявки ({mine.length})</Text>
        {mine.length === 0 ? <Text style={styles.empty}>Нет заявок</Text> : mine.map(req => (
          <TouchableOpacity key={req.id} style={styles.card} onPress={() => openRequestDetail(req)}>
            <View style={styles.cardHeader}><Text style={styles.cardTitle}>{getTenantName(req.tenantId)}</Text><Text style={[styles.statusBadge, req.status === 'new' ? styles.statusNew : req.status === 'in_progress' ? styles.statusProgress : styles.statusDone]}>{req.status === 'new' ? 'Новая' : req.status === 'in_progress' ? 'В работе' : 'Выполнена'}</Text></View>
            <Text style={styles.cardText}>{getCategoryName(req.categoryId)}</Text>
            {req.comment ? <Text style={styles.cardComment}>{req.comment}</Text> : null}
            {req.photos && req.photos.length > 0 && <Text style={styles.photoReportText}>📸 Фото: {req.photos.length}</Text>}
            <Text style={styles.cardDate}>{formatDate(req.createdAt)}</Text>
          </TouchableOpacity>
        ))}
      </View></ScrollView>
    );
  }

  // ДЕТАЛИ ЗАЯВКИ (просмотр фото)
  if (screen === 'request_detail' && viewRequest) {
    return (
      <ScrollView style={styles.container}><View style={styles.content}>
        <TouchableOpacity onPress={() => setScreen(currentUser?.role === 'master' ? 'master_requests' : 'home')}><Text style={styles.backLink}>← Назад</Text></TouchableOpacity>
        <Text style={styles.title}>Заявка</Text>
        <View style={styles.card}>
          <View style={styles.cardHeader}><Text style={styles.cardTitle}>{getTenantName(viewRequest.tenantId)}</Text><Text style={[styles.statusBadge, viewRequest.status === 'new' ? styles.statusNew : viewRequest.status === 'in_progress' ? styles.statusProgress : styles.statusDone]}>{viewRequest.status === 'new' ? 'Новая' : viewRequest.status === 'in_progress' ? 'В работе' : 'Выполнена'}</Text></View>
          <Text style={styles.cardText}>Категория: {getCategoryName(viewRequest.categoryId)}</Text>
          {viewRequest.comment ? <Text style={styles.cardComment}>Описание: {viewRequest.comment}</Text> : null}
          {viewRequest.assignedToName && <Text style={styles.cardText}>Мастер: {viewRequest.assignedToName}</Text>}
          <Text style={styles.cardDate}>Создана: {formatDate(viewRequest.createdAt)}</Text>
          {viewRequest.completedAt && <Text style={styles.cardDate}>Выполнена: {formatDate(viewRequest.completedAt)}</Text>}
          {viewRequest.photoReport ? <Text style={styles.cardComment}>Отчёт: {viewRequest.photoReport}</Text> : null}
        </View>
        {detailPhotosLoading ? (<View style={styles.loadingRow}><ActivityIndicator color="#ff5722" /><Text style={styles.loadingText}>Загрузка фото с сервера...</Text></View>) : detailPhotos.length > 0 ? (
          <View>
            <Text style={styles.sectionTitle}>Фотоотчёт ({detailPhotos.length}) — нажмите для просмотра</Text>
            <View style={styles.photosGridFull}>{detailPhotos.map((uri, i) => (<TouchableOpacity key={i} onPress={() => openPhotoViewer(i)} activeOpacity={0.7}><Image source={{ uri }} style={styles.photoFull} /></TouchableOpacity>))}</View>
          </View>
        ) : (<Text style={styles.empty}>Фотографий нет</Text>)}
        {mode === 'api' && currentUser?.role === 'tenant' && viewRequest.status === 'new' && !viewRequest.assignedTo && (
          <TouchableOpacity style={styles.dangerBtn} onPress={() => handleDeleteRequest(viewRequest.id)}><Text style={styles.dangerBtnText}>Удалить заявку</Text></TouchableOpacity>
        )}
        {photoViewerJsx}
      </View></ScrollView>
    );
  }

  return null;
}

const styles = StyleSheet.create({
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff' },
  loadingText: { marginTop: 10, color: '#666', fontSize: 16 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 20 },
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 20, paddingTop: 70 },
  loginContent: { padding: 20, paddingTop: 90 },
  gear: { position: 'absolute', top: 45, right: 20, zIndex: 10, padding: 8 },
  gearIcon: { fontSize: 26 },
  logo: { fontSize: 36, fontWeight: '900', color: '#1a1a2e', textAlign: 'center' },
  subtitle: { fontSize: 26, fontWeight: '800', color: '#ff5722', textAlign: 'center', marginBottom: 30 },
  welcome: { fontSize: 26, fontWeight: '800', marginBottom: 5 },
  role: { fontSize: 18, color: '#444', fontWeight: '600', marginBottom: 25 },
  title: { fontSize: 26, fontWeight: '800', color: '#1a1a2e', marginBottom: 20 },
  sectionTitle: { fontSize: 19, fontWeight: '800', color: '#1a1a2e', marginTop: 25, marginBottom: 10 },
  label: { fontSize: 16, fontWeight: '700', color: '#1a1a2e', marginTop: 15, marginBottom: 8 },
  input: { backgroundColor: '#f0f0f0', padding: 16, borderRadius: 10, marginBottom: 14, fontSize: 18, fontWeight: '700', color: '#111', borderWidth: 1, borderColor: '#d0d0d0' },
  textArea: { backgroundColor: '#f0f0f0', padding: 16, borderRadius: 10, marginBottom: 20, fontSize: 17, fontWeight: '600', color: '#111', borderWidth: 1, borderColor: '#d0d0d0', minHeight: 100 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
  opt: { backgroundColor: '#f0f0f0', paddingVertical: 12, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1, borderColor: '#d0d0d0', marginBottom: 8 },
  optSel: { backgroundColor: '#ff5722', borderColor: '#ff5722' },
  optText: { fontSize: 15, color: '#333', fontWeight: '600' },
  optTextSel: { color: '#fff', fontWeight: '700' },
  autoFloorBox: { backgroundColor: '#e8f5e9', padding: 14, borderRadius: 10, borderWidth: 1, borderColor: '#2e7d32' },
  autoFloorText: { fontSize: 17, color: '#2e7d32', fontWeight: '700' },
  infoBox: { backgroundColor: '#fff8e1', padding: 16, borderRadius: 12, borderWidth: 1, borderColor: '#f57c00' },
  infoText: { fontSize: 15, color: '#5d4037', fontWeight: '600', lineHeight: 22 },
  primaryBtn: { backgroundColor: '#ff5722', padding: 18, borderRadius: 50, alignItems: 'center', marginBottom: 12 },
  primaryBtnText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  successBtn: { backgroundColor: '#2e7d32', padding: 18, borderRadius: 50, alignItems: 'center', marginBottom: 12 },
  successBtnText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  secondaryBtn: { backgroundColor: '#f5f5f5', padding: 18, borderRadius: 50, alignItems: 'center', marginBottom: 12, borderWidth: 1, borderColor: '#e0e0e0' },
  secondaryBtnText: { color: '#1a1a2e', fontSize: 17, fontWeight: '700' },
  dangerBtn: { backgroundColor: '#fff', padding: 18, borderRadius: 50, alignItems: 'center', borderWidth: 2, borderColor: '#d32f2f', marginTop: 12 },
  dangerBtnText: { color: '#d32f2f', fontSize: 17, fontWeight: '800' },
  backLink: { color: '#ff5722', fontSize: 17, fontWeight: '700', marginBottom: 15 },
  hint: { textAlign: 'center', color: '#777', marginTop: 20, fontSize: 14, fontWeight: '600' },
  modeTag: { textAlign: 'center', color: '#ff5722', marginTop: 10, fontSize: 13, fontWeight: '700' },
  card: { backgroundColor: '#f5f5f5', padding: 16, borderRadius: 12, marginBottom: 12 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  cardTitle: { fontSize: 17, fontWeight: '800', color: '#1a1a2e' },
  cardText: { fontSize: 15, color: '#444', fontWeight: '600', marginBottom: 4 },
  cardComment: { fontSize: 15, color: '#222', backgroundColor: '#fff', padding: 10, borderRadius: 8, marginBottom: 6, fontWeight: '500' },
  cardDate: { fontSize: 13, color: '#888', fontWeight: '600' },
  statusBadge: { fontSize: 13, fontWeight: '800', padding: 6, borderRadius: 6 },
  statusNew: { backgroundColor: '#ffeb3b', color: '#000' },
  statusProgress: { backgroundColor: '#ff9800', color: '#fff' },
  statusDone: { backgroundColor: '#4caf50', color: '#fff' },
  roleBadge: { fontSize: 13, color: '#ff5722', fontWeight: '800' },
  deleteBtn: { backgroundColor: '#d32f2f', paddingVertical: 7, paddingHorizontal: 13, borderRadius: 8 },
  deleteText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  empty: { textAlign: 'center', color: '#999', marginTop: 30, fontSize: 16, fontWeight: '600' },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 20 },
  statBox: { backgroundColor: '#f5f5f5', padding: 15, borderRadius: 12, minWidth: '45%', alignItems: 'center' },
  statBoxRed: { backgroundColor: '#ffebee' }, statBoxYellow: { backgroundColor: '#fff8e1' }, statBoxGreen: { backgroundColor: '#e8f5e9' },
  statNumber: { fontSize: 30, fontWeight: '900', color: '#1a1a2e' },
  statNumberRed: { color: '#d32f2f' }, statNumberYellow: { color: '#f57c00' }, statNumberGreen: { color: '#2e7d32' },
  statLabel: { fontSize: 13, color: '#555', marginTop: 5, fontWeight: '600' },
  photoReportText: { fontSize: 15, color: '#2e7d32', fontWeight: '700', marginBottom: 5 },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 20 },
  tab: { flex: 1, padding: 13, borderRadius: 10, backgroundColor: '#f0f0f0', alignItems: 'center', borderWidth: 1, borderColor: '#d0d0d0' },
  tabActive: { backgroundColor: '#ff5722', borderColor: '#ff5722' },
  tabText: { fontSize: 14, color: '#333', fontWeight: '700' },
  tabTextActive: { color: '#fff' },
  photoActions: { flexDirection: 'row', gap: 10, marginBottom: 15 },
  photoBtn: { flex: 1, backgroundColor: '#f5f5f5', padding: 22, borderRadius: 12, alignItems: 'center', borderWidth: 1, borderColor: '#e0e0e0' },
  photoBtnIcon: { fontSize: 34, marginBottom: 6 },
  photoBtnText: { fontSize: 15, color: '#333', fontWeight: '700' },
  photosGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 15 },
  photosGridFull: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  photoItem: { position: 'relative', width: 100, height: 100, borderRadius: 8, overflow: 'hidden' },
  photoImage: { width: '100%', height: '100%' },
  photoFull: { width: 160, height: 160, borderRadius: 10 },
  photoRemove: { position: 'absolute', top: 5, right: 5, backgroundColor: '#d32f2f', width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  photoRemoveText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  viewerOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.95)' },
  viewerTopBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 45, paddingHorizontal: 20, paddingBottom: 10 },
  viewerCounter: { color: '#fff', fontSize: 17, fontWeight: '800' },
  viewerClose: { padding: 10 },
  viewerCloseText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  viewerCenter: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  viewerLoadingText: { color: '#ccc', marginTop: 12, fontSize: 15, fontWeight: '600' },
  viewerScroll: { flexGrow: 1, justifyContent: 'center' },
  viewerNav: { flexDirection: 'row', justifyContent: 'space-between', padding: 20, paddingBottom: 40 },
  viewerNavBtn: { backgroundColor: 'rgba(255,255,255,0.15)', paddingVertical: 14, paddingHorizontal: 24, borderRadius: 30 },
  viewerNavText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 },
  modalBox: { backgroundColor: '#fff', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 22, fontWeight: '800', color: '#1a1a2e', marginBottom: 15 },
  modalLabel: { fontSize: 15, fontWeight: '700', color: '#333', marginBottom: 8 },
  modalInput: { backgroundColor: '#f0f0f0', padding: 14, borderRadius: 10, fontSize: 15, fontFamily: 'monospace', borderWidth: 1, borderColor: '#d0d0d0', marginBottom: 15 },
  modeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 15 },
  modeLabel: { fontSize: 14, color: '#333', fontWeight: '600' },
});
