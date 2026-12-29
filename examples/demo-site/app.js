const btn = document.getElementById('pingBtn');
const status = document.getElementById('status');

if (btn && status) {
  btn.addEventListener('click', () => {
    status.textContent = `Aktif & siap dideploy (${new Date().toLocaleTimeString()})`;
  });
}
