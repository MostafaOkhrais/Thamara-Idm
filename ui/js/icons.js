'use strict';
/* Thamara icon set — 24x24 grid, 1.75px stroke, round caps/joins, one terracotta dot per icon (brand §05). */
(function () {
  const D = (x, y) => `<circle class="ac" cx="${x}" cy="${y}" r="1.7"/>`;
  const P = (d) => `<path d="${d}"/>`;
  const I = {
    add: P('M11 5v14M4 12h14') + D(19, 5),
    play: P('M8 5.5v13l10-6.5z') + D(19, 5),
    stop: '<rect x="6" y="6" width="12" height="12" rx="2.5"/>' + D(19, 5),
    stopAll: '<rect x="4" y="4" width="10" height="10" rx="2"/>' + P('M10 14v4a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-4') + D(19, 5),
    pause: P('M8 6v12M15 6v12') + D(19, 5),
    trash: P('M4.5 7h15M10 7V5h4v2M6.5 7l1 12h9l1-12M10.5 11v5M13.5 11v5') + D(19, 4),
    clean: P('M4 7l2 2 3-3M4 15l2 2 3-3M13 8h7M13 16h7') + D(19, 12),
    settings: P('M4 7h8M18 7h2M4 17h2M12 17h8') + '<circle cx="15" cy="7" r="2.5"/><circle cx="9" cy="17" r="2.5"/>' + D(4, 12),
    clock: '<circle cx="12" cy="12" r="8"/>' + P('M12 7.5V12l3 2') + D(12, 2.4),
    queuePlay: P('M4 7h10M4 12h5M4 17h5M13.5 12l6 3.5-6 3.5z') + D(19, 5),
    queueStop: P('M4 7h12M4 12h5M4 17h5') + '<rect x="13" y="13.5" width="6" height="6" rx="1.5"/>' + D(19, 5),
    grabber: '<circle cx="12" cy="12" r="8"/>' + P('M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16') + D(19.5, 5),
    folder: P('M4 8a2 2 0 0 1 2-2h3.5l2 2H18a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z') + D(18, 5),
    file: P('M7 3.5h6.5L18.5 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM13.5 3.5V8h5') + D(9, 15),
    link: P('M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1-1') + D(19, 19),
    search: '<circle cx="10.5" cy="10.5" r="5.5"/>' + P('M15 15l4.5 4.5') + D(19, 5),
    sun: '<circle cx="12" cy="12" r="3.8"/>' + P('M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M18 6l-1.4 1.4M7.4 16.6L6 18') + D(19.2, 4.8),
    moon: P('M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z') + D(18, 5),
    download: P('M12 4v10M7.5 10l4.5 4.5 4.5-4.5M5 19h14') + D(19, 5),
    check: P('M5 12.5l4.5 4.5L19 7.5') + D(19, 19),
    checkCircle: '<circle cx="12" cy="12" r="8"/>' + P('M8.5 12.2l2.5 2.5 4.5-5') + D(19.5, 4.5),
    x: P('M6 6l12 12M18 6L6 18') + D(19, 19),
    copy: '<rect x="8.5" y="8.5" width="10" height="11" rx="2"/>' + P('M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2') + D(18, 5),
    open: P('M13 5h6v6M19 5l-8 8M17 14v3.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 5 17.5v-9A1.5 1.5 0 0 1 6.5 7H10') + D(6, 19),
    refresh: P('M19 12a7 7 0 1 1-2.3-5.2M19 5v4.5h-4.5') + D(12, 12),
    info: '<circle cx="12" cy="12" r="8"/>' + P('M12 11v5') + D(12, 7.8),
    bolt: P('M13 3.5L6 13h5l-1 7.5L18 11h-5.2z') + D(19, 5),
    list: P('M4 7h16M4 12h16M4 17h10') + D(19, 17),
    all: P('M12 4v10M7.5 10l4.5 4.5 4.5-4.5M4.5 19.5h15') + D(19, 5),
    unfinished: '<circle cx="12" cy="12" r="8"/>' + P('M12 7.5V12l3 2') + D(19.4, 5),
    archive: P('M4 6.5h16V10H4zM5.5 10v8.5h13V10M10 14h4') + D(19, 4),
    doc: P('M7 3.5h6.5L18.5 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM13.5 3.5V8h5M8.5 13h7M8.5 16.5h5') + D(9, 6.5),
    music: P('M9 17.5V6.5l10-2V15') + '<circle cx="6.8" cy="17.5" r="2.2"/><circle cx="16.8" cy="15" r="2.2"/>' + D(19, 4),
    video: '<rect x="3.5" y="6" width="17" height="12" rx="2.5"/>' + P('M10.5 9.5v5l4-2.5z') + D(19, 4.5),
    program: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/>' + P('M3.5 9.5h17') + D(6.5, 7.3),
    image: '<rect x="4" y="5" width="16" height="14" rx="2.5"/>' + P('M5 17l4.5-4.5 3 3 2.5-2.5 4 4') + D(9, 9.5),
    shield: P('M12 3.5l7 2.5v5.5c0 4-3 7-7 9-4-2-7-5-7-9V6z') + P('M9 12l2.2 2.2L15 10') + D(18, 4),
    drop: P('M12 4v9M8 9.5l4 4 4-4M5 17.5h14') + D(19, 5),
    queue: P('M4 7h16M4 12h16M4 17h10') + D(19, 17),
    globe: '<circle cx="12" cy="12" r="8"/>' + P('M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16') + D(19, 5),
    keyboard: '<rect x="3.5" y="6.5" width="17" height="11" rx="2.5"/>' + P('M7 10.5h.01M10.5 10.5h.01M14 10.5h.01M7 14h10') + D(18, 10.5),
    warn: P('M12 4.5l8 14H4z') + P('M12 10v4') + D(12, 16.6),
    power: P('M12 4v8M7.2 7.5a7 7 0 1 0 9.6 0') + D(19, 5),
  };
  window.icon = function (name, size) {
    const s = size || 20;
    return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || I.file}</svg>`;
  };
  window.ICONS = I;
})();
