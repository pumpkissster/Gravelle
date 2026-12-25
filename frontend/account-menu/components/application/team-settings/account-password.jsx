// BoardUI's account password row and strength meter, with the reader's password policy.
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Input } from '@/components/base/input/input';
import { Meter } from '@/components/base/meter/meter';
import { useDirection } from '@/components/foundations/direction/direction';
import { AccountCard, AccountRow } from './account-rows';
import { AccountBody, AccountButton, AccountFooter, AccountHeader } from './account-controls';

const strengthLabels = ['未输入', '较弱', '一般', '良好', '较强'];
const tones = ['error', 'error', 'warning', 'accent', 'success'];

function strengthOf(value) {
  if (!value) return 0;
  if (value.length < 8) return 1;
  const signals = [value.length >= 12, /\d/.test(value), /[^\p{L}\p{N}\s]/u.test(value),
    (/[a-z]/.test(value) && /[A-Z]/.test(value)) || value.length >= 16];
  return Math.max(1, signals.filter(Boolean).length);
}

export function PasswordFields({ prefix, values, setValues, busy, error }) {
  const strength = strengthOf(values.password);
  function field(key, label) {
    const id = key.replace('_', '-');
    const invalid = error?.field === id;
    return (
      <Input id={prefix + '-' + id} name={key} label={label} type="password"
        className="board-field-host" fieldClassName="board-field-shell"
        autoComplete={key === 'current_password' ? 'current-password' : 'new-password'}
        placeholder={key === 'password' ? '8–256 个字符' : undefined}
        maxLength={256} value={values[key]} isDisabled={busy}
        onChange={value => setValues({ ...values, [key]: value })}
        validationBehavior="aria" isInvalid={invalid} errorMessage={invalid ? error.message : undefined} />
    );
  }

  return (
    <>
      {prefix === 'profile' && field('current_password', '当前密码')}
      <div className="flex flex-col gap-2">
        {field('password', '新密码')}
        <Meter label="密码强度" size="sm" tone={tones[strength]} value={strength * 25}
          valueLabel={strengthLabels[strength]} />
      </div>
      {field('password_confirm', '确认新密码')}
    </>
  );
}

function AccountPasswordModal({ actions, onClose, onChanged }) {
  const dialog = useRef(null);
  const direction = useDirection();
  const [values, setValues] = useState({ current_password: '', password: '', password_confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const managed = actions.managed;
  const prefix = managed ? 'user' : 'profile';
  const modalId = prefix + '-password';

  useLayoutEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    modal.querySelector('input').focus();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    if (error?.field) dialog.current.querySelector('#' + prefix + '-' + error.field)?.focus();
  }, [error, prefix]);

  async function submit(event) {
    event.preventDefault();
    event.stopPropagation(); // The modal is portaled from the profile form.
    if (busy) return;
    try {
      if (managed) {
        // A reset is staged until the administrator saves the account.
        const password = actions.users.managedPassword(values, true);
        onChanged({ password, password_confirm: values.password_confirm });
        return;
      }
      const payload = actions.users.passwordPayload(values);
      setError(null);
      setBusy(true);
      await actions.saveProfile(payload);
      onChanged();
    } catch (failure) {
      setError({ field: failure.status === 401 ? 'current-password' : failure.field, message: failure.message });
      setBusy(false);
    }
  }

  return createPortal(
    <dialog ref={dialog} id={modalId + '-dialog'} className="settings-dialog account-dialog account-password-dialog"
      dir={direction} lang="zh-CN" aria-labelledby={modalId + '-title'}
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <form noValidate onSubmit={submit}>
        <AccountHeader id={modalId} title={managed ? '重置密码' : '修改密码'} close={onClose} disabled={busy} />
        <AccountBody>
          <div className="flex flex-col gap-4">
            <PasswordFields prefix={prefix} values={values} busy={busy} error={error}
              setValues={next => { setValues(next); setError(null); }} />
            <p className="text-body-2-regular text-text-secondary">
              {managed ? '点击“保存修改”后，新密码生效，此账号需要重新登录。' : '修改后，其他设备需要重新登录。'}
            </p>
          </div>
        </AccountBody>
        <AccountFooter errorId={modalId + '-error'} error={!error?.field && error?.message}>
          <AccountButton disabled={busy} onClick={onClose}>取消</AccountButton>
          <AccountButton type="submit" id={modalId + '-save'} variant="primary" disabled={busy}>
            {busy ? '正在保存…' : managed ? '确认' : '保存密码'}
          </AccountButton>
        </AccountFooter>
      </form>
    </dialog>,
    document.body,
  );
}

export function AccountPasswordSection({ actions, busy, draft, setDraft }) {
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  const prefix = actions.managed ? 'user' : 'profile';
  const staged = !!draft?.password;
  const description = actions.managed
    ? (staged ? '保存修改后，新密码将生效。' : '重置密码后，此账号需要重新登录。')
    : (changed ? '密码已更新，其他设备需要重新登录。' : '密码修改后立即生效。');
  return (
    <section aria-labelledby={prefix + '-security-heading'} className="flex flex-col gap-2">
      <h3 id={prefix + '-security-heading'} className="text-headline-semibold">账户安全</h3>
      <AccountCard>
        <AccountRow label="密码" inline description={<span role="status">{description}</span>}>
          <AccountButton id={prefix + '-change-password'} size="small" disabled={busy}
            onClick={() => staged ? setDraft({ password: '', password_confirm: '' }) : setOpen(true)}>
            {staged ? '撤销重置' : actions.managed ? '重置密码' : '修改密码'}
          </AccountButton>
        </AccountRow>
      </AccountCard>
      {open && <AccountPasswordModal actions={actions} onClose={() => setOpen(false)}
        onChanged={next => {
          if (actions.managed) setDraft(next);
          else setChanged(true);
          setOpen(false);
        }} />}
    </section>
  );
}
