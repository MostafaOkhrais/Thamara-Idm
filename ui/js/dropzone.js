(() => {
  const z = document.getElementById('z');
  window.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over'); });
  window.addEventListener('dragleave', () => z.classList.remove('over'));
  window.addEventListener('drop', (e) => {
    e.preventDefault(); z.classList.remove('over');
    const txt = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
    const urls = txt.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s));
    if (urls.length) window.thamara.call('dropUrls', urls);
  });
  z.addEventListener('click', () => window.thamara.call('showMain'));
})();
