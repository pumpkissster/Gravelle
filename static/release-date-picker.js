(() => {
  'use strict';
  const model = window.GravelleReleaseDateModel;

  function enhance(native) {
    const controls = window.GravelleBoardControls;
    if (!model || !controls?.mountDatePicker) return null;
    const field = native.closest('dialog').querySelector('#release-date-field');
    const input = controls.mountTextField(field.querySelector('input'));
    const trigger = field.querySelector('button');

    function validate(showError = false) {
      const value = input.value.trim();
      const invalid = Boolean(value && !model.isISODate(value));
      input.setCustomValidity(invalid ? '请输入有效日期，格式为 YYYY-MM-DD。' : '');
      if (invalid && (showError || value.length === 10)) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      if (!invalid) native.value = value;
    }

    const picker = controls.mountDatePicker(trigger, {
      getValue: () => native.value,
      canClear: () => Boolean(input.value),
      today: model.today,
      onSelect(value) { input.value = value; validate(); },
    });
    input.addEventListener('input', () => validate());
    input.addEventListener('blur', () => { input.value = input.value.trim(); validate(true); });
    input.addEventListener('invalid', () => validate(true));
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' && event.altKey && trigger.getAttribute('aria-expanded') !== 'true') {
        event.preventDefault();
        trigger.click();
      }
    });
    native.labels[0].htmlFor = input.id;
    native.hidden = true;
    field.hidden = false;
    return {
      sync() {
        picker.close();
        input.value = native.value;
        validate();
      },
    };
  }

  window.GravelleReleaseDatePicker = { enhance };
})();
