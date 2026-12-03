// Выбираем тему до первой отрисовки, чтобы не было «вспышки» неверных цветов.
(function () {
  var theme = 'dark';
  try {
    theme = localStorage.getItem('gv-theme') || (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  } catch (e) { /* localStorage недоступен */ }
  document.documentElement.setAttribute('data-theme', theme);
})();
