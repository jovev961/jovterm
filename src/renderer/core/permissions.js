'use strict';

// Settings → Permissions (macOS only, src/main/mac-permissions.js). Read when the page is shown and when the
// window gets the focus back from System Settings; nothing polls.
const permissionIds = ['screen', 'accessibility'];

function renderPermissions(status) {
  if (!status) return;
  for (const id of permissionIds) {
    $('permission-' + id + '-state').textContent = status[id] ? 'Allowed' : 'Not allowed';
    $('permission-' + id + '-repair').hidden = status[id] || !status.repairable;
  }
  $('permission-source').hidden = status.repairable;
}

async function refreshPermissions() {
  try { renderPermissions(await window.jov.permissionStatus()); } catch (error) { report(error); }
}

function initPermissions() {
  if (!mac) return;
  const category = document.querySelector('[data-settings="permissions"]');
  category.hidden = false;
  category.addEventListener('click', refreshPermissions);
  window.addEventListener('focus', () => {
    if ($('preferences').open && category.getAttribute('aria-current') === 'true') refreshPermissions();
  });
  for (const id of permissionIds) {
    $('permission-' + id + '-open').onclick = () => window.jov.permissionOpen(id).catch(report);
    $('permission-' + id + '-repair').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try { renderPermissions(await window.jov.permissionRepair(id)); } catch (error) { report(error); }
      button.disabled = false;
    };
  }
}
