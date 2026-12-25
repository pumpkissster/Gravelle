/* Shared account rules for the settings UI. The server enforces all access. */
((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GravelleUsers = api;
})(typeof window === 'undefined' ? globalThis : window, () => {
  'use strict';
  const isAdmin = user => user?.role === 'admin' && user.enabled !== false;
  const can = user => isAdmin(user);
  const storageKey = (name, user) => `gravelle-user-${encodeURIComponent(String(user?.id ?? 'signed-out'))}-${name}`;
  function readPreference(storage, name, user, legacyName) {
    if (!user) return null;
    const key = storageKey(name, user);
    let value = null;
    try {
      value = storage.getItem(key);
      if (value !== null) return value;
      if (value === null && legacyName) value = storage.getItem(storageKey(legacyName, user));
      if (value === null && legacyName && isAdmin(user) && Number(user.id) === 1) value = storage.getItem(legacyName);
    } catch (_) { return null; }
    // Keep historical records intact for older clients. Failed migration writes
    // must not discard an otherwise readable preference (for example at quota).
    if (value !== null) { try { storage.setItem(key, value); } catch (_) { /* Applies to this visit. */ } }
    return value;
  }
  const canManage = user => Boolean(user && user.role === 'user' && Number(user.id) !== 1);
  function payload(values, { creating = false, libraries = [] } = {}) {
    const fail = (message, field) => { const error = new Error(message); error.field = field; throw error; };
    const username = String(values.username || '').trim();
    if (username.length < 2 || username.length > 40) fail('用户名需要 2–40 个字符。', 'username');
    const password = managedPassword(values, creating);
    const knownIds = new Map(libraries.map(library => [String(library.id), library.id]));
    const library_ids = [...new Set((values.library_ids || []).map(String))].filter(id => knownIds.has(id)).map(id => knownIds.get(id));
    return { username, enabled: values.enabled !== false, library_ids, ...(password ? { password } : {}) };
  }
  function managedPassword(values, required = false) {
    const fail = (message, field) => { const error = new Error(message); error.field = field; throw error; };
    const password = String(values.password || '');
    if (!password && values.password_confirm) fail('请先输入新密码。', 'password');
    if (required && !password) fail('请设置密码。', 'password');
    if (password && (password.length < 8 || password.length > 256)) fail('密码需要 8–256 个字符。', 'password');
    if (password && password !== String(values.password_confirm || '')) fail('两次输入的密码不一致。', 'password-confirm');
    return password;
  }
  function visibilityPayload(selected, libraries = []) {
    const knownIds = new Map(libraries.map(library => [String(library.id), library.id]));
    return { visible_library_ids: [...new Set((selected || []).map(String))].filter(id => knownIds.has(id)).map(id => knownIds.get(id)) };
  }
  function readingDirection(book, library) {
    const valid = value => ['ltr', 'rtl', 'ttb'].includes(value);
    const preference = book?.reading_preferences?.reading_direction;
    if (valid(preference)) return preference;
    if (valid(book?.reading_direction_stored)) return book.reading_direction_stored;
    const override = book?.reading_direction_override;
    if (valid(override)) return override;
    // Complete API records expose the override separately. Use the underlying
    // default so double-page's temporary LTR fallback does not lose stored TTB.
    if ((Object.hasOwn(book || {}, 'reading_direction_override') || book?.reading_mode === 'webtoon') && valid(library?.reading_direction)) return library.reading_direction;
    return valid(book?.reading_direction) ? book.reading_direction : valid(library?.reading_direction) ? library.reading_direction : 'ltr';
  }
  function profilePayload(values, avatar = {}) {
    const fail = (message, field) => { const error = new Error(message); error.field = field; throw error; };
    const username = String(values.username || '').trim();
    if (username.length < 2 || username.length > 40) fail('用户名需要 2–40 个字符。', 'username');
    const changingPassword = values.password || values.current_password || values.password_confirm;
    return { username, ...avatar, ...(changingPassword ? passwordPayload(values) : {}) };
  }
  function passwordPayload(values) {
    const fail = (message, field) => { const error = new Error(message); error.field = field; throw error; };
    const password = String(values.password || '');
    const current = String(values.current_password || '');
    if (!password) fail('请先输入新密码。', 'password');
    if (password.length < 8 || password.length > 256) fail('密码需要 8–256 个字符。', 'password');
    if (!current) fail('修改密码时，请输入当前密码。', 'current-password');
    if (password !== String(values.password_confirm || '')) fail('两次输入的新密码不一致。', 'password-confirm');
    return { password, current_password: current };
  }
  async function saveChanges({ profile, visibility, saveProfile, saveVisibility, onProfileSaved = () => {}, onVisibilitySaved = () => {} }) {
    let profileSaved = false; let visibilitySaved = false;
    try {
      if (profile) { const result = await saveProfile(profile); await onProfileSaved(result); profileSaved = true; }
      if (visibility) { const result = await saveVisibility(visibility); await onVisibilitySaved(result); visibilitySaved = true; }
      return { profileSaved, visibilitySaved };
    } catch (error) { error.profileSaved = profileSaved; error.visibilitySaved = visibilitySaved; throw error; }
  }
  return { isAdmin, can, storageKey, readPreference, canManage, payload, managedPassword, visibilityPayload, readingDirection, profilePayload, passwordPayload, saveChanges };
});
