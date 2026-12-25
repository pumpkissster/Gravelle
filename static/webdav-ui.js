// The same editor serves the storage page and the inline "add" shortcut.
window.GravelleWebDAV = (() => {
  'use strict';

  function create({ api, post, node, isAdmin, toast, boardControls }) {
    const host = node('section');
    host.id = 'storage-settings';
    host.hidden = true;
    const byId = id => document.getElementById('webdav-' + id);
    const dialog = byId('dialog'), form = byId('form'), fields = byId('fields');
    const status = byId('status'), error = byId('error');
    const controls = [...form.querySelectorAll('input, button:not(#webdav-close)')];
    let request, editor, unmount;

    function message(text = '', failed = false) {
      status.hidden = !text || failed;
      error.hidden = !text || !failed;
      (failed ? error : status).textContent = text;
      if (text && dialog.open) (failed ? error : status).scrollIntoView({ block: 'nearest' });
    }

    function clear() {
      request?.abort();
      request = null;
      editor = null;
      controls.forEach(el => { el.disabled = false; });
      for (const input of fields.querySelectorAll('input')) input.value = '';
      message();
    }

    function passwordRule() {
      const source = editor?.source;
      const required = !source || byId('url').value.trim() !== source.url || byId('user').value.trim() !== source.username;
      byId('password').required = required;
      byId('password').placeholder = !required ? '留空保留原密码' : source ? '请重新输入密码' : '';
    }

    function openEditor(options) {
      if (!isAdmin() || dialog.open) return;
      clear();
      editor = options;
      const source = options.source;
      byId('title').textContent = source ? '编辑网盘存储' : '添加网盘存储';
      byId('save').textContent = source ? '保存修改' : options.inline ? '保存并浏览' : '添加存储';
      byId('name').value = source?.name || '';
      byId('url').value = source?.url || '';
      byId('user').value = source?.username || '';
      byId('intro').hidden = !!source;
      const linked = source?.libraries?.length;
      byId('linked').hidden = !linked;
      byId('linked').textContent = linked ? '此连接用于 ' + source.libraries.join('、') + '。更改地址或账号会影响这些媒体库的内容。' : '';
      passwordRule();
      dialog.showModal();
      dialog.querySelector('.dialog-body').scrollTop = 0;
      byId('name').focus();
    }

    async function connect(test) {
      if (!editor || request || !dialog.open || !isAdmin()) return;
      passwordRule();
      if (!form.reportValidity()) return;
      const { source, onSaved, inline } = editor;
      const payload = { action: test ? 'test' : source ? 'update' : 'save',
        name: byId('name').value.trim(), url: byId('url').value.trim(),
        username: byId('user').value.trim(), password: byId('password').value };
      if (source) Object.assign(payload, { id: source.id, revision: source.revision });
      const current = request = new AbortController();
      controls.forEach(el => { el.disabled = true; });
      message('正在检查目录读取权限…');
      try {
        const result = await post('/api/webdav', payload, { signal: current.signal });
        if (current !== request || !dialog.open || !isAdmin()) return;
        if (test) {
          message('连接成功，根目录下有 ' + result.folders + ' 个文件夹。');
        } else {
          dialog.close();
          clear();
          onSaved({ id: result.path.slice('dav://'.length), name: payload.name });
          if (!inline) toast(source ? '存储设置已更新。' : '网盘存储已添加。');
        }
      } catch (failure) {
        if (current === request) message(failure.message, true);
      } finally {
        if (current === request) {
          request = null;
          controls.forEach(el => { el.disabled = false; });
        }
      }
    }

    byId('close').addEventListener('click', () => dialog.close());
    byId('test').addEventListener('click', () => connect(true));
    form.addEventListener('submit', event => { event.preventDefault(); connect(false); });
    form.addEventListener('input', () => { message(); passwordRule(); });
    dialog.addEventListener('close', () => { if (!dialog.open) clear(); });

    function closeEditor() {
      if (dialog.open) dialog.close();
      clear();
    }
    document.getElementById('library-dialog').addEventListener('close', () => {
      if (editor?.inline) closeEditor();
    });

    function hide() {
      if (unmount) {
        unmount();
        unmount = null;
        host.hidden = true;
      }
      if (editor && !editor.inline) closeEditor();
    }
    return {
      host, openEditor, hide,
      reset() { hide(); closeEditor(); },
      show() {
        if (!isAdmin() || unmount) return;
        host.hidden = false;
        unmount = boardControls.mountStoragePage(host, { api, post, openEditor });
      },
    };
  }

  return { create };
})();
