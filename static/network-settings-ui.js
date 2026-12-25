/* Administrator network controls. Entry codes are never stored in browser storage. */
((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GravelleNetworkSettingsUI = api;
})(typeof window === 'undefined' ? globalThis : window, () => {
  'use strict';
  const MAX_CERTIFICATE_BYTES = 16 * 1024 * 1024;
  function certificateFile(file) {
    if (!file || typeof file.name !== 'string' || file.name.length > 255 || /[\x00-\x1f\x7f/\\:]/.test(file.name) || !/\.(pfx|p12)$/i.test(file.name)) throw new Error('请选择 .pfx 或 .p12 证书文件。');
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_CERTIFICATE_BYTES) throw new Error('证书文件不能为空，且不能超过 16 MiB。');
  }
  async function readCertificateUpload(file, encode = globalThis.btoa) {
    certificateFile(file);
    let buffer;
    try { buffer = await file.arrayBuffer(); } catch (_) { throw new Error('无法读取证书文件，请重新选择后重试。'); }
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== file.size) throw new Error('证书文件读取不完整，请重新选择后重试。');
    const bytes = new Uint8Array(buffer), parts = [];
    // Each full chunk is divisible by three, so only the final chunk is padded.
    for (let offset = 0; offset < bytes.length; offset += 24576) parts.push(encode(String.fromCharCode(...bytes.subarray(offset, offset + 24576))));
    return { name: file.name, data: parts.join('') };
  }
  function publicUrl(value) {
    const text = String(value || '').trim(); if (!text) return '';
    if (/[\s\\]/.test(text)) throw new Error('公网分享地址只能填写 http 或 https 的域名与端口。');
    let url; try { url = new URL(text); } catch (_) { throw new Error('请填写完整的公网分享地址，例如 https://photos.example.com。'); }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('公网分享地址不能包含路径、账号、密码或查询参数。');
    return url.origin;
  }
  function payload(value) {
    let code = String(value.security_entry_code || '').trim();
    if (value.security_entry_enabled && !/^[A-Za-z0-9_-]{8,64}$/.test(code)) throw new Error('安全入口码需要 8–64 位英文字母、数字、下划线或短横线。');
    if (!value.security_entry_enabled && !/^[A-Za-z0-9_-]{8,64}$/.test(code)) code = '';
    const data = { security_entry_enabled: Boolean(value.security_entry_enabled), security_entry_code: code, share_port_enabled: Boolean(value.share_port_enabled), public_share_url: publicUrl(value.public_share_url) };
    if (Object.prototype.hasOwnProperty.call(value, 'certificate_upload') && value.connection_mode !== 'https') throw new Error('请先启用 HTTPS，再上传证书。');
    if (Object.prototype.hasOwnProperty.call(value, 'connection_mode')) {
      if (!['http', 'proxy', 'https'].includes(value.connection_mode)) throw new Error('请选择有效的连接方式。');
      data.connection_mode = value.connection_mode;
      if (Object.prototype.hasOwnProperty.call(value, 'certificate_upload')) {
        const upload = value.certificate_upload;
        if (value.connection_mode !== 'https' || !upload || typeof upload.data !== 'string' || !upload.data || upload.data.length > Math.ceil(MAX_CERTIFICATE_BYTES / 3) * 4 || upload.data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(upload.data)) throw new Error('上传的证书格式无效，请重新选择文件。');
        const size = upload.data.length * 3 / 4 - (upload.data.endsWith('==') ? 2 : upload.data.endsWith('=') ? 1 : 0);
        certificateFile({ name: upload.name, size });
        data.certificate_upload = { name: upload.name, data: upload.data };
      } else if (Object.prototype.hasOwnProperty.call(value, 'certificate_path')) {
        const path = String(value.certificate_path || '').trim();
        if (path.length > 4096 || /[\x00-\x1f\x7f]/.test(path) || value.connection_mode === 'https' && !/\.(pfx|p12)$/i.test(path)) throw new Error('请上传证书，或填写服务器上的 .pfx 或 .p12 证书文件路径。');
        data.certificate_path = path;
      }
      if (Object.prototype.hasOwnProperty.call(value, 'certificate_password')) {
        if (typeof value.certificate_password !== 'string' || value.certificate_password.length > 1024) throw new Error('证书密码格式不正确。');
        data.certificate_password = value.certificate_password;
      }
    }
    return data;
  }
  function valid(value) {
    const base = Boolean(value && typeof value.security_entry_enabled === 'boolean' && typeof value.security_entry_code === 'string' && typeof value.security_entry_path === 'string' && typeof value.share_port_enabled === 'boolean' && Number.isInteger(value.share_port) && value.share_port > 0 && value.share_port <= 65535 && typeof value.share_listening === 'boolean' && typeof value.public_share_url === 'string' && ['docker', 'desktop', 'source'].includes(value.runtime));
    if (!base || ['certificate_password', 'certificate_upload', 'certificate_password_ciphertext'].some(key => Object.prototype.hasOwnProperty.call(value, key))) return false;
    const keys = ['connection_mode', 'certificate_path', 'certificate_password_set', 'https_port', 'https_listening', 'https_error', 'share_scheme'];
    if (keys.every(key => !Object.prototype.hasOwnProperty.call(value, key))) return true;
    return ['http', 'proxy', 'https'].includes(value.connection_mode) && typeof value.certificate_path === 'string' && typeof value.certificate_password_set === 'boolean' && Number.isInteger(value.https_port) && value.https_port > 0 && value.https_port <= 65535 && typeof value.https_listening === 'boolean' && typeof value.https_error === 'string' && ['http', 'https'].includes(value.share_scheme);
  }
  function entryUrl(code, enabled, base) {
    const url = new URL(base); url.pathname = enabled ? '/' + encodeURIComponent(code) : '/'; url.search = ''; url.hash = ''; return url.href;
  }
  function replaceEntry(value, win) {
    const path = value.security_entry_enabled ? value.security_entry_path : '/';
    if (value.security_entry_enabled && (!/^[A-Za-z0-9_-]{8,64}$/.test(value.security_entry_code) || path !== '/' + value.security_entry_code) || !/^\/[A-Za-z0-9_-]*$/.test(path)) throw new Error('服务端返回的安全入口不正确，请刷新后重试。');
    const url = new URL(win.location.href); url.pathname = path; url.search = ''; win.history.replaceState(win.history.state, '', url.pathname + url.hash);
  }
  function create({ host, api, post, isAdmin, toast = () => {}, onSaved = () => {}, mountTextField, mountFileUpload, mountSwitch, createActionButton, window: injectedWindow }) {
    const doc = host.ownerDocument, win = injectedWindow || doc.defaultView || window;
    let generation = 0, active = false, snapshot = null, loading = null, busy = false, dirty = false, edits = 0, clearPassword = false, selectedCertificate = null, filledCertificatePath = '';
    const authorized = () => typeof isAdmin === 'function' ? Boolean(isAdmin()) : Boolean(isAdmin);
    const el = (tag, cls, text) => {
      if (tag === 'button') {
        const action = createActionButton?.(cls, text);
        if (action) return action;
      }
      const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node;
    };
    const button = (text, handler, primary = false) => { const node = el('button', 'button ' + (primary ? 'button-primary' : 'button-secondary'), text); node.type = 'button'; if (handler) node.addEventListener('click', handler); return node; };
    const input = (name, label) => { const node = el('input'); node.name = name; node.id = 'network-' + name; node.setAttribute('aria-label', label); return node; };
    const toggle = (name, title, hint) => {
      const row = el('label', 'network-toggle-row');
      const text = el('span', 'network-toggle-copy');
      const description = el('small', '', hint);
      text.append(el('strong', '', title), description);
      const control = input(name, title);
      control.type = 'checkbox';
      control.setAttribute('role', 'switch');
      row.append(text, control);
      return { row, control, description };
    };
    host.classList.add('network-settings-page'); host.hidden = true;
    const form = el('form', 'network-settings-form');
    const error = el('p', 'network-error'); error.setAttribute('role', 'alert'); error.hidden = true;
    const status = el('p', 'network-save-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const https = el('section', 'settings-panel network-card'); https.append(el('h2', '', 'HTTPS'));
    const httpsEnabled = toggle('https_enabled', '启用 HTTPS', '关闭时使用 HTTP；外部反向代理提供 HTTPS 时无需开启。');
    const certificateDetails = el('div', 'network-details network-certificate-details');
    const pathLabel = el('div', 'network-field'); const pathCaption = el('label', '', '证书文件'); pathCaption.htmlFor = 'network-certificate_path'; pathLabel.append(pathCaption); let certificatePath = input('certificate_path', '证书文件路径'); certificatePath.type = 'text'; certificatePath.autocomplete = 'off'; certificatePath.spellcheck = false; certificatePath.maxLength = 4096; certificatePath.placeholder = '上传证书，或填写服务器上的文件路径';
    const certificateInput = input('certificate_file', '选择 PFX 或 P12 证书文件'); certificateInput.type = 'file'; certificateInput.accept = '.pfx,.p12'; certificateInput.hidden = true;
    const uploadCertificate = mountFileUpload ? el('div') : button('上传证书', () => { if (!busy && authorized() && httpsEnabled.control.checked && snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'connection_mode')) certificateInput.click(); });
    mountFileUpload?.(certificateInput, { target: uploadCertificate, variant: 'certificate', label: '上传证书', onSelect: selectCertificate });
    const pathControls = el('div', 'network-input-actions'); pathControls.append(certificatePath, uploadCertificate); pathLabel.append(pathControls, el('small', 'network-hint', '支持 PFX／P12，最多 16 MiB；也可填写服务器已有证书的路径。'));
    const uploadStatus = el('div', 'network-upload-status'); const uploadHint = el('span', 'network-hint'); uploadHint.setAttribute('role', 'status'); const cancelUpload = button('取消上传', () => { clearCertificateFile(); certificatePassword.value = ''; clearPassword = false; changed(); }); uploadStatus.append(uploadHint, cancelUpload); uploadStatus.hidden = true;
    const passwordLabel = el('label', 'network-field'); passwordLabel.append(el('span', '', '证书密码')); const passwordControls = el('div', 'network-input-actions'); let certificatePassword = input('certificate_password', '证书密码'); certificatePassword.type = 'password'; certificatePassword.autocomplete = 'new-password'; certificatePassword.maxLength = 1024; certificatePassword.placeholder = '证书没有密码时留空';
    const clearStoredPassword = button('清除已保存密码', () => { certificatePassword.value = ''; clearPassword = !clearPassword; changed(); }); passwordControls.append(certificatePassword, clearStoredPassword); const passwordHint = el('small', 'network-hint'); passwordLabel.append(passwordControls, passwordHint);
    const httpsPortRow = el('div', 'network-port-row'); const httpsPort = el('strong', 'network-port'); const httpsListening = el('span', 'network-listening'); httpsListening.setAttribute('role', 'status'); httpsPortRow.append(httpsPort, httpsListening); const httpsPortHint = el('p', 'network-hint'); certificateDetails.append(pathLabel, certificateInput, uploadStatus, passwordLabel, httpsPortRow, httpsPortHint); https.append(httpsEnabled.row, certificateDetails);
    const security = el('section', 'settings-panel network-card'); security.append(el('h2', '', '安全入口'));
    const enabled = toggle('security_entry_enabled', '启用安全入口', '通过专属路径进入阅读器，降低登录入口被随意发现的机会。'); security.append(enabled.row);
    const entry = el('div', 'network-details'); const codeLabel = el('label', 'network-field'); codeLabel.append(el('span', '', '安全入口码')); const codeControls = el('div', 'network-input-actions'); let code = input('security_entry_code', '安全入口码'); code.type = 'text'; code.autocomplete = 'off'; code.spellcheck = false; code.maxLength = 64; code.minLength = 8; code.pattern = '[A-Za-z0-9_-]{8,64}'; code.placeholder = '8–64 位英文字母、数字、_ 或 -';
    const generate = button('随机生成', () => { try { const bytes = new Uint8Array(18); win.crypto.getRandomValues(bytes); code.value = Array.from(bytes, n => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'[n & 63]).join(''); changed(); } catch (_) { showError('暂时无法生成入口码，请手动填写。'); } }); codeControls.append(code, generate); codeLabel.append(codeControls);
    const address = el('output', 'network-entry-url'); address.setAttribute('aria-label', '安全入口完整地址'); const copyEntry = button('复制地址', async () => { try { await win.navigator.clipboard.writeText(address.textContent); toast('安全入口地址已复制'); } catch (_) { toast('请选中安全入口地址后复制'); } }); const addressRow = el('div', 'network-address-row'); addressRow.append(address, copyEntry);
    entry.append(codeLabel, addressRow, el('p', 'network-hint', '保存后请收藏完整地址，并同步告知其他账号。安全入口只增加入口控制，不能代替密码和 HTTPS。'), el('p', 'network-hint network-recovery', '忘记入口时：Windows 或 macOS 请先停止阅读器，再通过启动器关闭安全入口。Docker 请先停止原容器，再按部署说明使用同一数据映射运行一次性恢复容器。恢复只关闭安全入口，不修改账号和写真。')); security.append(entry);
    const sharing = el('section', 'settings-panel network-card'); sharing.append(el('h2', '', '独立分享端口')); const separate = toggle('share_port_enabled', '启用独立分享端口', '公网只转发分享端口，登录与管理继续通过默认端口访问。'); sharing.append(separate.row);
    const shareDetails = el('div', 'network-details'); const portRow = el('div', 'network-port-row'); const port = el('strong', 'network-port'); const listening = el('span', 'network-listening'); listening.setAttribute('role', 'status'); portRow.append(port, listening); const portHint = el('p', 'network-hint'); const shareProtocolHint = el('p', 'network-hint'); shareDetails.append(portRow, portHint, shareProtocolHint, el('p', 'network-hint', '此端口只提供分享页面及其必需资源，根地址、账号登录和管理接口不开放。')); sharing.append(shareDetails);
    const publicPanel = el('section', 'settings-panel network-card'); publicPanel.append(el('h2', '', '公网分享地址')); const publicLabel = el('label', 'network-field'); publicLabel.append(el('span', '', '分享链接前缀')); let publicInput = input('public_share_url', '公网分享地址'); publicInput.type = 'url'; publicInput.autocomplete = 'off'; publicInput.spellcheck = false; publicInput.placeholder = 'https://photos.example.com'; publicInput.maxLength = 2048; publicLabel.append(publicInput); const publicHint = el('p', 'network-hint'); publicPanel.append(publicLabel, publicHint);
    const actions = el('div', 'network-actions'); const refresh = button('刷新状态', () => load(true).catch(() => {})); const discard = button('放弃修改', () => { if (snapshot) { dirty = false; fill(snapshot); showError(''); update(); } }); const save = el('button', 'button button-primary', '保存网络设置'); save.type = 'submit'; actions.append(refresh, discard, save); form.append(https, security, sharing, publicPanel, actions, status); host.append(error, form);
    for (const { control } of [httpsEnabled, enabled, separate]) mountSwitch?.(control);
    if (mountTextField) {
      certificatePath = mountTextField(certificatePath);
      certificatePassword = mountTextField(certificatePassword);
      code = mountTextField(code);
      publicInput = mountTextField(publicInput);
    }
    function showError(message, reveal = false) { let text = String(message || ''); if (certificatePassword.value) text = text.split(certificatePassword.value).join('［已隐藏］'); error.textContent = text; error.hidden = !text; if (text && reveal && active) error.scrollIntoView?.({ block: 'nearest' }); }
    function clearCertificateFile() { selectedCertificate = null; certificateInput.value = ''; }
    function fill(value) { clearCertificateFile(); enabled.control.checked = value.security_entry_enabled; code.value = value.security_entry_code; separate.control.checked = value.share_port_enabled; publicInput.value = value.public_share_url; httpsEnabled.control.checked = value.connection_mode === 'https'; filledCertificatePath = certificatePath.value = value.certificate_path || ''; certificatePassword.value = ''; clearPassword = false; }
    function update() {
      const unavailable = busy || !snapshot, tlsSupported = Boolean(snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'connection_mode')), ownCertificate = httpsEnabled.control.checked; for (const control of [enabled.control, separate.control, code, generate, publicInput]) control.disabled = unavailable;
      httpsEnabled.control.disabled = unavailable || !tlsSupported;
      certificatePassword.disabled = certificateInput.disabled = unavailable || !ownCertificate || !tlsSupported;
      if (!mountFileUpload) uploadCertificate.disabled = certificateInput.disabled;
      certificatePath.disabled = certificateInput.disabled || Boolean(selectedCertificate);
      certificatePath.required = ownCertificate && !selectedCertificate;
      certificateDetails.hidden = !ownCertificate;
      uploadStatus.hidden = !selectedCertificate; cancelUpload.disabled = unavailable; uploadHint.textContent = selectedCertificate ? selectedCertificate.name + ' · 保存后上传并使用此证书。' : '';
      clearStoredPassword.hidden = !snapshot?.certificate_password_set; clearStoredPassword.disabled = unavailable || !ownCertificate; clearStoredPassword.textContent = clearPassword ? '取消清除密码' : '清除已保存密码';
      certificatePassword.placeholder = snapshot?.certificate_password_set && !clearPassword ? '已设置，留空继续使用' : '证书没有密码时留空'; passwordHint.textContent = clearPassword ? '保存后将清除已保存的证书密码。' : snapshot?.certificate_password_set ? '已有密码不会在网页显示。留空保留，填写新密码后保存即可替换。' : '证书有密码时填写，密码仅保存在服务端。';
      httpsEnabled.description.textContent = !tlsSupported && snapshot ? '当前服务尚不支持 HTTPS 配置。' : ownCertificate ? '使用已有证书提供 HTTPS，原 HTTP 端口继续可用。' : '关闭时使用 HTTP；外部反向代理提供 HTTPS 时无需开启。';
      httpsPort.textContent = snapshot ? 'HTTPS 端口 ' + (snapshot.https_port || 8443) : 'HTTPS 端口 —'; const pendingHttps = snapshot?.connection_mode !== 'https' && ownCertificate;
      httpsListening.textContent = pendingHttps ? '保存后启用' : snapshot?.https_listening ? '正在监听' : snapshot?.https_error || '尚未开始监听'; httpsListening.dataset.state = !pendingHttps && snapshot?.https_listening ? 'ready' : 'idle';
      httpsPortHint.textContent = snapshot?.runtime === 'docker' ? 'Docker 容器内 HTTPS 端口固定为 8443，请在部署时映射 8443。' : snapshot?.runtime === 'desktop' ? '如需修改 HTTPS 端口，请在 Windows 或 macOS 启动器中设置。' : 'HTTPS 端口由服务启动参数配置，设置页面仅显示实际端口。';
      code.disabled = generate.disabled = unavailable || !enabled.control.checked;
      code.required = enabled.control.checked; entry.hidden = !enabled.control.checked; shareDetails.hidden = !separate.control.checked; save.disabled = unavailable || Boolean(loading) || !dirty; discard.disabled = unavailable || !dirty; refresh.disabled = busy || Boolean(loading); form.setAttribute('aria-busy', String(busy || Boolean(loading)));
      status.textContent = busy ? '正在保存…' : dirty ? '有尚未保存的修改' : snapshot ? '设置已保存' : '正在读取网络设置…';
      try { address.textContent = entryUrl(code.value, true, win.location.href); } catch (_) { address.textContent = ''; } copyEntry.disabled = unavailable || !/^[A-Za-z0-9_-]{8,64}$/.test(code.value);
      port.textContent = snapshot ? (snapshot.share_scheme === 'https' ? 'HTTPS' : 'HTTP') + ' · 端口 ' + snapshot.share_port : '端口 —';
      listening.textContent = !snapshot?.share_port_enabled ? '未启用' : snapshot.share_listening ? '正在监听' : snapshot.share_error || '尚未开始监听'; listening.dataset.state = snapshot?.share_port_enabled && snapshot.share_listening ? 'ready' : 'idle';
      portHint.textContent = snapshot?.runtime === 'docker' ? 'Docker 容器内分享端口固定为 8081，请在部署时映射 8081。设置页面不修改容器端口；宿主机端口由部署映射决定。' : snapshot?.runtime === 'desktop' ? '如需修改分享端口，请在 Windows 或 macOS 启动器中设置。' : '分享端口由服务启动参数配置，设置页面仅负责启用或关闭。';
      shareProtocolHint.hidden = !ownCertificate; shareProtocolHint.textContent = pendingHttps ? '保存后，独立分享端口改用 HTTPS，与主服务共用同一份证书。' : '独立分享端口使用 HTTPS，与主服务共用同一份证书。';
      publicHint.textContent = '仅填写 http / https 的域名和端口，不带 /share 等路径。留空将使用当前主机地址与端口，可能无法从外网访问。';
    }
    function changed() { dirty = true; edits++; showError(''); update(); }
    for (const control of [enabled.control, separate.control]) control.addEventListener('change', changed);
    for (const control of [code, publicInput]) control.addEventListener('input', changed);
    httpsEnabled.control.addEventListener('change', () => { if (!httpsEnabled.control.checked) { clearCertificateFile(); certificatePassword.value = ''; clearPassword = false; } changed(); });
    function selectCertificate(file) {
      if (busy || !snapshot || !authorized() || !httpsEnabled.control.checked || !Object.prototype.hasOwnProperty.call(snapshot, 'connection_mode')) { clearCertificateFile(); update(); return; }
      if (!file) { clearCertificateFile(); changed(); return; }
      try { certificateFile(file); selectedCertificate = file; changed(); }
      catch (problem) { clearCertificateFile(); dirty = true; edits++; update(); showError(problem.message, true); }
    }
    certificateInput.addEventListener('change', () => selectCertificate(certificateInput.files?.[0]));
    certificatePath.addEventListener('input', changed); certificatePassword.addEventListener('input', () => { if (certificatePassword.value) clearPassword = false; changed(); });
    async function load(force = false) {
      if (!authorized()) throw new Error('仅管理员可管理网络设置。');
      if (busy) throw new Error('正在保存网络设置，请稍后重试。');
      if (loading) return loading; if (snapshot && !force) return snapshot;
      const token = generation, edit = edits;
      const operation = (async () => { try { const value = await api('/api/network-settings'); if (token !== generation || !authorized()) throw new Error('账户已切换。'); if (!valid(value)) throw new Error('网络设置格式不正确，请重试。'); snapshot = value; if (!dirty && edit === edits) fill(value); showError(''); update(); return value; } catch (problem) { if (token === generation && authorized()) { showError(problem.message || '暂时无法读取网络设置。'); } throw problem; } finally { if (token === generation) { loading = null; update(); } } })(); loading = operation; update(); return operation;
    }
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || loading || !snapshot || !authorized() || !form.reportValidity()) return;
      const token = generation, edit = edits, file = selectedCertificate;
      let data, draft; try { draft = { security_entry_enabled: enabled.control.checked, security_entry_code: code.value, share_port_enabled: separate.control.checked, public_share_url: publicInput.value,
        ...(Object.prototype.hasOwnProperty.call(snapshot, 'connection_mode') ? { connection_mode: httpsEnabled.control.checked ? 'https' : 'http',
          ...(certificatePath.value !== filledCertificatePath ? { certificate_path: certificatePath.value } : {}),
          ...(httpsEnabled.control.checked && (certificatePassword.value || clearPassword) ? { certificate_password: clearPassword ? '' : certificatePassword.value } : {}) } : {}) }; if (file) certificateFile(file); else data = payload(draft); } catch (problem) { showError(problem.message, true); return; }
      busy = true; showError(''); update();
      try {
        if (file) { const upload = await readCertificateUpload(file, win.btoa?.bind(win) || globalThis.btoa); if (token !== generation || !authorized() || edit !== edits || file !== selectedCertificate || !httpsEnabled.control.checked) return; data = payload({ ...draft, certificate_upload: upload }); }
        if (token !== generation || !authorized()) return;
        const value = await post('/api/network-settings', data); if (token !== generation || !authorized()) return; if (!valid(value)) throw new Error('服务端未返回完整网络设置，请刷新状态核对。'); replaceEntry(value, win); snapshot = value; dirty = false; fill(value); onSaved(value); toast('网络设置已保存'); }
      catch (problem) { if (token === generation && authorized()) showError(problem.message || '保存失败，请重试。', true); }
      finally { if (token === generation) { busy = false; update(); } }
    });
    return { getSettings: load, show() { if (!authorized()) return; host.hidden = false; if (!active) { active = true; load(true).catch(() => {}); } }, hide() { active = false; host.hidden = true; }, reset() { generation++; active = false; snapshot = null; loading = null; busy = dirty = false; clearPassword = false; clearCertificateFile(); edits++; code.value = publicInput.value = certificatePath.value = certificatePassword.value = filledCertificatePath = ''; httpsEnabled.control.checked = enabled.control.checked = separate.control.checked = false; host.hidden = true; showError(''); update(); } };
  }
  return { publicUrl, payload, valid, entryUrl, replaceEntry, readCertificateUpload, MAX_CERTIFICATE_BYTES, create };
});
