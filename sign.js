(() => {
  const canvas = document.getElementById('pad');
  const form = document.getElementById('signform');
  if (!canvas || !form) return;
  const ctx = canvas.getContext('2d');
  let drawing = false, drawn = false, last = null;

  function size() {
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const keep = drawn ? canvas.toDataURL() : null;
    canvas.width = r.width * dpr;
    canvas.height = r.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
    if (keep) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, r.width, r.height); img.src = keep; }
  }
  const pos = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  canvas.addEventListener('pointerdown', e => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); e.preventDefault(); });
  canvas.addEventListener('pointermove', e => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; drawn = true; e.preventDefault();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => canvas.addEventListener(t, () => { drawing = false; }));
  document.getElementById('clearpad').addEventListener('click', () => { ctx.clearRect(0, 0, canvas.width, canvas.height); drawn = false; });
  window.addEventListener('resize', size);
  size();

  form.addEventListener('submit', e => {
    if (!form.checkValidity()) return;
    document.getElementById('signature_png').value = drawn ? canvas.toDataURL('image/png') : '';
    const btn = document.getElementById('submitbtn');
    if (btn.disabled) { e.preventDefault(); return; }
    btn.disabled = true; btn.textContent = 'Signing...';
  });
})();
