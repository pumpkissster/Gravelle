import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RiAddLine, RiCloudLine, RiHardDrive2Line, RiRefreshLine } from '@remixicon/react';
import { DirectionProvider } from '@/components/foundations/direction/direction';
import { AccountButton } from '@/components/application/team-settings/account-controls';
import { AccountIconTile, AccountListRow } from '@/components/application/team-settings/account-rows';
import { cx } from '@/utils/cx';

function Status({ error, busy, label }) {
  return <span className={cx('storage-status text-body-2-medium', error && 'is-error', busy && 'is-busy')} role="status">
    {busy ? '检查中…' : error ? '不可用' : label}
  </span>;
}

// Leave two of the server's four WebDAV slots free for reading and browsing.
function connectionChecker(post) {
  const waiting = [];
  let active = 0;
  return async (id, revision, signal) => {
    if (active >= 2) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try {
      signal.throwIfAborted();
      return await post('/api/webdav', { action: 'check', id, revision }, { signal });
    } finally {
      if (waiting.length) waiting.shift()();
      else active--;
    }
  };
}

function CloudRow({ source, post, check, edit, reload }) {
  const [state, setState] = useState({ busy: !source.error, error: source.error });
  const [removing, setRemoving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [removeError, setRemoveError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const { id, name, revision, libraries } = source;
  useEffect(() => {
    if (source.error) return;
    const request = new AbortController();
    setState({ busy: true });
    check(id, revision, request.signal)
      .then(result => { if (!request.signal.aborted) setState({ folders: result.folders }); })
      .catch(error => { if (!request.signal.aborted) setState({ error: error.message }); });
    return () => request.abort();
  }, [attempt, id, revision, source.error, check]);

  async function remove() {
    setDeleting(true);
    try {
      await post('/api/webdav', { action: 'remove', id, revision });
      reload();
    } catch (error) {
      setRemoveError(error.message);
      setDeleting(false);
    }
  }

  return <div className="storage-row">
    <AccountListRow tile={<AccountIconTile icon={RiCloudLine} />} title={<bdi>{name}</bdi>}
      badge={<Status {...state} label="已连接" />} meta={source.url && <bdi dir="ltr">{source.url}</bdi>}>
      {!source.error && <>
        <AccountButton size="small" disabled={state.busy || deleting} leadingIcon={RiRefreshLine}
          onClick={() => setAttempt(value => value + 1)}>{state.error ? '重新连接' : '测试连接'}</AccountButton>
        <AccountButton size="small" disabled={deleting} onClick={() => edit(source)}>编辑</AccountButton>
      </>}
      <AccountButton size="small" variant="ghost" disabled={deleting || !!libraries.length} title={libraries.length ? '请先从媒体库移除此存储的目录' : undefined}
        onClick={() => { setRemoveError(''); setRemoving(!removing); }}>移除</AccountButton>
    </AccountListRow>
    <div className="storage-row-detail text-body-2-regular">
      {state.error && <p className="storage-error">{state.error}</p>}
      <p>{state.folders != null && '根目录下有 ' + state.folders + ' 个文件夹 · '}
        {libraries.length ? '用于 ' + libraries.join('、') : '暂无媒体库使用'}</p>
      {removing && <div className="storage-confirm">
        <p>移除后会删除保存在本机的连接信息，网盘文件将保留。</p>
        <AccountButton size="small" disabled={deleting} onClick={() => setRemoving(false)}>取消</AccountButton>
        <AccountButton size="small" variant="danger" disabled={deleting} onClick={remove}>确认移除</AccountButton>
        {removeError && <p role="alert" className="storage-error">{removeError}</p>}
      </div>}
    </div>
  </div>;
}

function StoragePage({ api, post, openEditor }) {
  const check = useMemo(() => connectionChecker(post), [post]);
  const [inventory, setInventory] = useState(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const reload = () => setVersion(value => value + 1);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    api('/api/storage', { signal: request.signal })
      .then(result => { if (!request.signal.aborted) setInventory({ ...result, version }); })
      .catch(failure => { if (!request.signal.aborted) setError(failure.message); });
    return () => request.abort();
  }, [api, version]);

  const edit = source => openEditor({ source, onSaved: reload });
  return <DirectionProvider locale="zh-CN">
    <section className="settings-panel">
      <div className="storage-heading">
        <h2>本地存储</h2>
        <AccountButton size="small" leadingIcon={RiRefreshLine} onClick={reload}>刷新状态</AccountButton>
      </div>
      {error && <p role="alert" className="storage-error">{error}</p>}
      {!inventory && !error && <p role="status">正在读取存储信息…</p>}
      {inventory?.local.map(item => <div className="storage-row" key={item.path}>
        <AccountListRow tile={<AccountIconTile icon={RiHardDrive2Line} />} title={<bdi dir="ltr">{item.path}</bdi>}
          meta={item.error || '本地根目录'} badge={<Status error={item.error} label="可访问" />} />
      </div>)}
      <p className="settings-intro">如需增减本地根目录，请在启动器或 Docker 挂载设置中调整。</p>
    </section>
    <section className="settings-panel">
      <div className="storage-heading">
        <h2>网盘存储</h2>
        <AccountButton id="storage-add" variant="primary" leadingIcon={RiAddLine} onClick={() => edit(null)}>添加存储</AccountButton>
      </div>
      {inventory?.sources.length === 0 && <div className="storage-empty">
        <AccountIconTile icon={RiCloudLine} />
        <strong className="text-headline-medium">还没有网盘连接</strong>
        <p className="text-body-regular">添加 OpenList 或 WebDAV 连接后，即可在写真库和杂志库里选择网盘文件夹。</p>
      </div>}
      {inventory?.sources.map(source => <CloudRow key={source.id + ':' + inventory.version} source={source}
        edit={edit} reload={reload} post={post} check={check} />)}
    </section>
  </DirectionProvider>;
}

export function mountStoragePage(host, options) {
  const root = createRoot(host);
  root.render(<StoragePage {...options} />);
  return () => root.unmount();
}
