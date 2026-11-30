export function bindHeaderMenus(bar) {
  const document = bar.ownerDocument;
  const triggers = [...bar.querySelectorAll('button[aria-haspopup="menu"]')];
  const menus = new Map(triggers.map(trigger => [trigger, document.getElementById(trigger.getAttribute('aria-controls'))]));
  const commandFor = button => document.getElementById(button.dataset.command);
  let active;

  for (const menu of menus.values()) {
    for (const button of menu.querySelectorAll('button')) {
      button.tabIndex = -1;
      if (!button.hasAttribute('role')) button.setAttribute('role', 'menuitem');
    }
  }

  function refresh() {
    if (!active) return;
    for (const button of active.menu.querySelectorAll('[data-command]')) {
      const command = commandFor(button);
      button.disabled = command.disabled || Boolean(command.closest('[inert]'));
      if (button.hasAttribute('aria-checked')) button.setAttribute('aria-checked', command.getAttribute('aria-pressed'));
      if (button.hasAttribute('data-command-label')) button.querySelector('span').textContent = command.getAttribute('aria-label');
    }
  }

  function position() {
    if (!active) return;
    const { trigger, menu } = active;
    const anchor = trigger.getBoundingClientRect();
    const left = trigger.closest('.export-dropdown') ? anchor.right - menu.offsetWidth : anchor.left;
    const rightLimit = document.documentElement.clientWidth - menu.offsetWidth - 8;
    menu.style.left = `${Math.max(8, Math.min(rightLimit, left))}px`;
    menu.style.top = `${anchor.bottom + 5}px`;
  }

  function close(focus = false) {
    if (!active) return false;
    const { trigger, menu } = active;
    active = null;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (focus) trigger.focus({ preventScroll: true });
    return true;
  }

  function choices() {
    return [...active.menu.querySelectorAll('button:not(:disabled)')].filter(button => button.getClientRects().length);
  }

  function open(trigger, last = false) {
    close();
    const menu = menus.get(trigger);
    active = { trigger, menu };
    refresh();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    position();
    (choices().at(last ? -1 : 0) ?? trigger).focus({ preventScroll: true });
  }

  bar.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (menus.has(button)) {
      if (active?.trigger === button) close(true);
      else open(button);
    } else if (active && button?.closest('[role="menu"]') === active.menu) {
      close(true);
      const command = commandFor(button);
      if (command && !command.disabled && !command.closest('[inert]')) command.click();
    }
  }, true);

  bar.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const { key, target } = event;
    if (menus.has(target) && (key === 'ArrowDown' || key === 'ArrowUp')) {
      event.preventDefault();
      open(target, key === 'ArrowUp');
      return;
    }
    if (!active) return;
    if (key === 'Tab') {
      close(true);
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const index = triggers.indexOf(active.trigger) + (key === 'ArrowLeft' ? -1 : 1);
      event.preventDefault();
      open(triggers.at(index % triggers.length));
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const buttons = choices();
    const index = buttons.indexOf(target) + (key === 'ArrowUp' ? -1 : 1);
    const next = key === 'Home' ? buttons[0] : key === 'End' ? buttons.at(-1) : buttons.at(index % buttons.length);
    next?.focus();
  });

  for (const type of ['pointerdown', 'focusin']) {
    document.addEventListener(type, event => {
      if (active && !active.trigger.parentElement.contains(event.target)) close();
    });
  }
  document.defaultView.addEventListener('resize', position);
  return { open, close, refresh };
}
