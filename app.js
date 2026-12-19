/* ═══════════════════════════════════════════════════════════════════
   Бесконечный холст: перетаскивание, инерция, зацикливание сетки,
   масштаб (ctrl + колесо), карточки проектов.

   Два слоя:
   • «тени»  — выцветшие работы, движутся медленнее (глубина);
   • передний — сами работы с подписями.

   Правится редко — наполнение живёт в works.js
   ═══════════════════════════════════════════════════════════════════ */

(() => {
  "use strict";

  /* ── настройки ──────────────────────────────────────────────────── */
  const CFG = {
    cols:      4,      // колонок в базовом блоке, который зацикливается
    cellW:     620,    // ширина ячейки, px
    cellH:     460,    // высота ячейки, px
    stagger:   140,    // вертикальный сдвиг каждой следующей колонки
    ease:      0.09,   // плавность следования за курсором (0..1)
    friction:  0.94,   // затухание инерции после броска
    wheel:     1.15,   // чувствительность колеса / трекпада
    minScale:  0.45,
    maxScale:  1.8,

    ghostParallax: 0.45,  // тени двигаются медленнее переднего слоя
    ghostOpacity:  0.16,  // и почти растворены в фоне
    ghostsMinWidth: 820   // уже этой ширины экрана слой теней не строится:
                          // на телефоне он стоит кадров дороже, чем даёт красоты
  };

  /* формы плиток. Ключ ставится в works.js полем size —
     подбирается под пропорции обложки, чтобы её не резало */
  const SIZES = {
    portrait:  [340, 450],   // 0.76 — вертикальная
    square:    [370, 370],   // 1.00
    photo:     [420, 300],   // 1.40
    mockup:    [460, 307],   // 1.50 — макет на мониторе, ровно 3:2
    landscape: [440, 290],   // 1.52
    screen:    [470, 294],   // 1.60 — обычный скриншот экрана
    wide:      [500, 270],   // 1.85 — широкий скриншот
    ultrawide: [520, 240],   // 2.17
    panorama:  [545, 224]    // 2.43 — панорама первого экрана
  };

  const PALETTE = [
    ["#1b1c22", "#3a3f4d"], ["#22201c", "#4a4032"], ["#181f22", "#2f4a4d"],
    ["#20191f", "#4a2f45"], ["#1c221b", "#354a30"], ["#221c1c", "#4d3434"]
  ];

  /* ── помощники ──────────────────────────────────────────────────── */
  const $ = (sel, root = document) => root.querySelector(sel);
  const mod = (n, m) => ((n % m) + m) % m;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pad2 = (n) => String(n + 1).padStart(2, "0");
  /* стабильный «случайный» разброс: одинаковый при каждой загрузке */
  const rnd = (seed) => { const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

  /* реальные размеры окна; 1280×800 подставляем только если браузер отдал
     ноль (так бывает у страницы, открытой в фоновой вкладке) */
  const шир = () => window.innerWidth  || 1280;
  const выс = () => window.innerHeight || 800;

  const stage   = $("#stage");
  const front   = $("#canvas");
  const ghosts  = $("#ghosts");
  const overlay = $("#overlay");
  const inner   = $("#overlayInner");
  const hint    = $("#hint");

  /* ── заглушка вместо картинки ───────────────────────────────────── */
  function placeholder(i, w, h) {
    const [a, b] = PALETTE[i % PALETTE.length];
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}" viewBox="0 0 ${Math.round(w)} ${Math.round(h)}">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/>` +
      `</linearGradient></defs>` +
      `<rect width="${Math.round(w)}" height="${Math.round(h)}" fill="url(#g)"/>` +
      `<circle cx="${w * 0.72}" cy="${h * 0.28}" r="${Math.min(w, h) * 0.22}" fill="#f2f0ea" opacity=".05"/>` +
      `<text x="${w / 2}" y="${h / 2}" fill="#f2f0ea" fill-opacity=".22" font-family="monospace" ` +
      `font-size="${Math.min(w, h) * 0.34}" text-anchor="middle" dominant-baseline="central">${pad2(i)}</text>` +
      `</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  /* тёмный или светлый текст положить на цвет кнопки — считаем по яркости */
  function контрастныйТекст(hex) {
    const канал = (i) => {
      const c = parseInt(hex.substr(i, 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const яркость = 0.2126 * канал(1) + 0.7152 * канал(3) + 0.0722 * канал(5);
    return яркость > 0.42 ? "#0a0a0b" : "#fff";
  }

  const srcOf   = (i, w, h) => WORKS[i].image || placeholder(i, w, h);
  /* на холст ставим облегчённую версию: на телефоне — самую лёгкую,
     полноразмерная нужна только в карточке проекта */
  const мелкийЭкран = шир() < 900;
  /* теням хватает самой лёгкой картинки: они размыты и обесцвечены */
  const призрачное = (i, w, h) => {
    const т = WORKS[i].thumb;
    return т ? т.replace("thumbs/", "thumbs/small/") : srcOf(i, w, h);
  };
  const thumbOf = (i, w, h) => {
    const т = WORKS[i].thumb;
    if (!т) return srcOf(i, w, h);
    return мелкийЭкран ? т.replace("thumbs/", "thumbs/small/") : т;
  };

  /* ── сборка слоя ────────────────────────────────────────────────── */
  function buildLayer({ host, cellW, cellH, stagger, parallax, ghost, список }) {
    /* колонки подбираем под число работ: при фильтре их может остаться
       две-три, и сетка 4×N рассыпалась бы дырами */
    const cols   = clamp(Math.round(Math.sqrt(список.length * 1.4)), 1, ghost ? 3 : 4);
    const rows   = Math.max(1, Math.ceil(список.length / cols));
    const totalW = cols * cellW;
    const totalH = rows * cellH;

    /* сколько раз повторить блок, чтобы экран всегда был закрыт.
       Ширину и высоту берём не меньше разумного минимума: если страница
       открыта в фоновой вкладке, окно может отдать нули, и тогда холст
       собрался бы в один блок с дырами по краям. */
    const repX = Math.ceil(шир() / CFG.minScale / totalW) + 1;
    const repY = Math.ceil(выс() / CFG.minScale / totalH) + 1;

    const tiles = [];
    const frag  = document.createDocumentFragment();

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const номер = r * cols + c;
        const seed = номер + (ghost ? 97 : 0);
        /* в переднем слое лишние ячейки оставляем пустыми — работа не должна
           дублироваться на холсте; тени спокойно переиспользуют картинки */
        if (!ghost && номер >= список.length) continue;
        const i = список[mod(номер, список.length)];
        let [w, h] = SIZES[WORKS[i].size] || SIZES.square;

        /* тени разного калибра и вразнобой — иначе видно сетку */
        if (ghost) {
          const k = 0.4 + rnd(seed) * 1.1;
          w = Math.round(w * k);
          h = Math.round(h * k);
        }

        const x = c * cellW + cellW / 2 + (ghost ? (rnd(seed + 1) - 0.5) * cellW * 0.7 : 0);
        const y = r * cellH + cellH / 2 + c * stagger + (ghost ? (rnd(seed + 2) - 0.5) * cellH * 0.7 : 0);

        for (let rx = 0; rx < repX; rx++) {
          for (let ry = 0; ry < repY; ry++) {
            const el = document.createElement(ghost ? "div" : "article");
            el.className = ghost ? "tile tile--ghost" : "tile";
            el.style.width  = w + "px";
            el.style.height = (ghost ? h : h + 28) + "px";
            el.style.marginLeft = -w / 2 + "px";
            el.style.marginTop  = -h / 2 + "px";

            el.innerHTML =
              `<div class="tile__media" style="height:${h}px">` +
                `<img src="${ghost ? призрачное(i, w, h) : thumbOf(i, w, h)}" alt="${ghost ? "" : WORKS[i].title}" ` +
                  `draggable="false" decoding="async">` +
              `</div>` +
              (ghost ? "" :
                `<div class="tile__meta">` +
                  `<span class="tile__num">${pad2(i)}</span>` +
                  `<h2 class="tile__title">${WORKS[i].title}</h2>` +
                  `<span class="tile__tag">${WORKS[i].tag}</span>` +
                `</div>`);

            if (!ghost) el.dataset.i = i;

            const img = el.querySelector("img");
            img.addEventListener("error", () => { img.src = placeholder(i, w, h); });

            frag.appendChild(el);
            tiles.push({
              el, w, h,
              bx: x + rx * totalW,
              by: y + ry * totalH,
              vis: true
            });
          }
        }
      }
    }

    host.appendChild(frag);
    return { host, tiles, parallax, ghost, rangeX: repX * totalW, rangeY: repY * totalH };
  }

  const layers = [];

  function собрать(список) {
    layers.length = 0;
    front.innerHTML = "";
    ghosts.innerHTML = "";

    /* шаг сетки всегда одинаковый: при коротком наборе плитки повторяются
       обоями — так сразу видно, сколько работ в разделе */
    const шагW = CFG.cellW;
    const шагH = CFG.cellH;

    if (шир() >= CFG.ghostsMinWidth && список.length > 2) {
      layers.push(buildLayer({
        host: ghosts,
        cellW: шагW * 1.45, cellH: шагH * 1.35,
        stagger: CFG.stagger * 1.6, parallax: CFG.ghostParallax, ghost: true, список
      }));
    }

    layers.push(buildLayer({
      host: front,
      cellW: шагW, cellH: шагH,
      stagger: CFG.stagger, parallax: 1, ghost: false, список
    }));
  }

  /* ── фильтр по типу сайта ───────────────────────────────────────── */
  const типы = [...new Set(WORKS.map((w) => w.tag))];
  let активный = null;                       // null = показываем всё

  function показать(тип) {
    активный = тип;
    const список = WORKS.map((w, i) => i).filter((i) => !тип || WORKS[i].tag === тип);
    собрать(список);
    навестись();
    [...filterList.children].forEach((b) =>
      b.classList.toggle("is-active", (b.dataset.tag || null) === тип));
    filterLabel.textContent = тип || "фильтр";
    filterBox.classList.toggle("is-picked", Boolean(тип));
    wake();
  }

  /* Ставим камеру так, чтобы центр экрана попал в промежуток между
     плитками: заголовок WEB VICTORY не должен лежать поверх работы.
     Перебираем точки внутри блока и берём ту, что дальше всех от плиток. */
  function навестись() {
    const перед = layers[layers.length - 1];
    if (!перед || !перед.tiles.length) return;

    const шаг = 16;
    let лучшая = { x: 0, y: 0 }, лучшее = -Infinity;

    for (let i = 0; i < шаг; i++) {
      for (let j = 0; j < шаг; j++) {
        const x = (i + 0.5) / шаг * перед.rangeX;
        const y = (j + 0.5) / шаг * перед.rangeY;
        let ближайшая = Infinity;
        for (const t of перед.tiles) {
          const dx = Math.abs(t.bx - x) - t.w / 2;
          const dy = Math.abs(t.by - y) - t.h / 2;
          ближайшая = Math.min(ближайшая, Math.max(dx, dy));
        }
        if (ближайшая > лучшее) { лучшее = ближайшая; лучшая = { x, y }; }
      }
    }

    cam.x = cam.tx = лучшая.x;
    cam.y = cam.ty = лучшая.y;
    cam.vx = cam.vy = 0;
  }

  const filterBox    = $("#filter");
  const filterToggle = $("#filterToggle");
  const filterList   = $("#filterList");
  const filterLabel  = $("#filterLabel");

  filterList.innerHTML =
    `<button class="filter__item is-active" role="menuitem">все</button>` +
    типы.map((t) => `<button class="filter__item" role="menuitem" data-tag="${t}">${t}</button>`).join("");

  function открытьФильтр(да) {
    filterBox.classList.toggle("is-open", да);
    filterList.hidden = !да;
    filterToggle.setAttribute("aria-expanded", String(да));
  }

  filterToggle.addEventListener("click", () => открытьФильтр(filterList.hidden));

  filterList.addEventListener("click", (e) => {
    const b = e.target.closest(".filter__item");
    if (!b) return;
    показать(b.dataset.tag || null);
    открытьФильтр(false);
  });

  /* клик мимо списка закрывает его */
  addEventListener("pointerdown", (e) => {
    if (!filterList.hidden && !filterBox.contains(e.target)) открытьФильтр(false);
  }, true);

  /* ── состояние камеры ───────────────────────────────────────────── */
  /* стартовый масштаб подбираем от ширины ячейки: в кадр должно попадать
     около трёх колонок работ на любом экране, от ноутбука до телефона */
  const startScale = clamp(шир() / (CFG.cellW * 3.2), CFG.minScale, 1);
  const cam = { x: 0, y: 0, tx: 0, ty: 0, vx: 0, vy: 0, s: startScale, ts: startScale };
  let dragging = false, moved = false, px = 0, py = 0, lx = 0, ly = 0;

  /* стартовое положение выбирает навестись() — сразу после сборки холста */

  /* ── ввод: мышь / палец ─────────────────────────────────────────── */
  stage.addEventListener("pointerdown", (e) => {
    dragging = true; moved = false;
    px = lx = e.clientX; py = ly = e.clientY;
    cam.vx = cam.vy = 0;
    wake();
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("is-dragging");
    document.body.classList.add("is-dragging");
    hideHint();
  });

  stage.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lx, dy = e.clientY - ly;
    lx = e.clientX; ly = e.clientY;
    cam.tx -= dx / cam.s;
    cam.ty -= dy / cam.s;
    /* скорость для инерции: сглаженная и с потолком, чтобы резкий рывок
       не улетал на тысячи пикселей */
    cam.vx = cam.vx * 0.6 + clamp(-dx / cam.s, -55, 55) * 0.4;
    cam.vy = cam.vy * 0.6 + clamp(-dy / cam.s, -55, 55) * 0.4;
    if (Math.hypot(e.clientX - px, e.clientY - py) > 6) moved = true;
    wake();
  });

  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    stage.classList.remove("is-dragging");
    document.body.classList.remove("is-dragging");

    /* короткий клик без протяжки = открыть работу.
       Плитку ищем под курсором: при pointer capture обычный click
       до неё не долетает. */
    if (!moved && e && e.type === "pointerup") {
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const tile = under && under.closest(".tile:not(.tile--ghost)");
      if (tile) openWork(Number(tile.dataset.i));
    }
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);
  stage.addEventListener("lostpointercapture", endDrag);

  /* колесо / трекпад, ctrl+колесо и пинч — масштаб */
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      cam.ts = clamp(cam.ts * (1 - e.deltaY * 0.01), CFG.minScale, CFG.maxScale);
    } else {
      cam.tx += e.deltaX * CFG.wheel / cam.s;
      cam.ty += e.deltaY * CFG.wheel / cam.s;
      cam.vx = cam.vy = 0;
    }
    wake();
    hideHint();
  }, { passive: false });

  /* стрелки на клавиатуре */
  addEventListener("keydown", (e) => {
    const step = 220 / cam.s;
    if (e.key === "Escape")     { closeOverlay(); открытьФильтр(false); }
    if (e.key === "ArrowLeft")  { cam.tx -= step; hideHint(); }
    if (e.key === "ArrowRight") { cam.tx += step; hideHint(); }
    if (e.key === "ArrowUp")    { cam.ty -= step; hideHint(); }
    if (e.key === "ArrowDown")  { cam.ty += step; hideHint(); }
    wake();
  });

  let hintHidden = false;
  function hideHint() {
    if (hintHidden) return;
    hintHidden = true;
    hint.classList.add("is-hidden");
  }

  /* ── цикл отрисовки ─────────────────────────────────────────────── */
  let settled = false;                 // кадр уже дорисован и ничего не движется
  const wake = () => { settled = false; };

  function frame() {
    /* пока открыта карточка — холст за ней, двигать его незачем.
       Фоновые вкладки браузер тормозит сам, лезть туда не надо:
       иначе снимок вкладки при переключении приложений выйдет пустым. */
    if (document.body.classList.contains("is-open")) {
      requestAnimationFrame(frame);
      return;
    }

    /* всё замерло: не пересчитываем сотню плиток каждый кадр,
       иначе телефон греется и лагает на ровном месте */
    const still = !dragging
      && Math.abs(cam.tx - cam.x) < 0.05
      && Math.abs(cam.ty - cam.y) < 0.05
      && Math.abs(cam.ts - cam.s) < 0.0005
      && Math.abs(cam.vx) < 0.05
      && Math.abs(cam.vy) < 0.05;

    if (still && settled) {
      requestAnimationFrame(frame);
      return;
    }
    settled = still;

    /* инерция после броска */
    if (!dragging && (Math.abs(cam.vx) > 0.05 || Math.abs(cam.vy) > 0.05)) {
      cam.tx += cam.vx; cam.ty += cam.vy;
      cam.vx *= CFG.friction; cam.vy *= CFG.friction;
    }

    cam.x += (cam.tx - cam.x) * CFG.ease;
    cam.y += (cam.ty - cam.y) * CFG.ease;
    cam.s += (cam.ts - cam.s) * CFG.ease;

    const scale = `scale(${cam.s.toFixed(4)})`;
    const vw = шир() / cam.s, vh = выс() / cam.s;
    const maxD = Math.hypot(vw / 2, vh / 2);

    for (const layer of layers) {
      layer.host.style.transform = scale;

      const halfX = layer.rangeX / 2, halfY = layer.rangeY / 2;
      const camX = cam.x * layer.parallax;
      const camY = cam.y * layer.parallax;

      for (const t of layer.tiles) {
        const x = mod(t.bx - camX + halfX, layer.rangeX) - halfX;
        const y = mod(t.by - camY + halfY, layer.rangeY) - halfY;

        const visible = Math.abs(x) < vw / 2 + t.w && Math.abs(y) < vh / 2 + t.h;
        if (!visible) {
          if (t.vis) { t.el.style.visibility = "hidden"; t.vis = false; }
          continue;
        }
        if (!t.vis) { t.el.style.visibility = "visible"; t.vis = true; }

        const d = Math.hypot(x, y) / maxD;              // 0 — центр, 1 — край
        t.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        t.el.style.opacity = layer.ghost
          ? (CFG.ghostOpacity * clamp(1.15 - d * 0.5, 0.4, 1)).toFixed(3)
          : clamp(1.2 - d * 0.55, 0.3, 1).toFixed(3);
      }
    }

    requestAnimationFrame(frame);
  }

  показать(null);                 // первая сборка холста: камера и цикл уже готовы
  requestAnimationFrame(frame);

  /* ── карточка проекта и текстовые страницы ──────────────────────── */
  function openWork(i) {
    const w = WORKS[i];
    /* галерея: если у работы несколько кадров — показываем все,
       иначе одну обложку. Грузятся только при открытии карточки. */
    const shots = (w.gallery && w.gallery.length) ? w.gallery : [srcOf(i, 1200, 750)];
    /* первый кадр грузим сразу, остальные по мере прокрутки:
       иначе карточка открывается пустой и кажется, что она «думает» */
    let первый = true;
    const режим = () => (первый ? ((первый = false), 'loading="eager" fetchpriority="high"') : 'loading="lazy"');

    inner.innerHTML =
      `<p class="doc__num">${pad2(i)} / работа</p>` +
      `<h2 class="doc__title">${w.title}</h2>` +
      `<p class="doc__facts"><span>${w.year}</span><span>${w.tag}</span></p>` +
      w.description.split("\n").filter(Boolean)
        .map((t) => `<p class="doc__text">${t}</p>`).join("") +
      shots.map((кадр) => {
        /* строка — одна картинка в рамке;
           массив — сплошная лента без стыков, как одна страница;
           { row: [...] } — ряд из нескольких кадров рядом (мобильные экраны) */
        if (кадр && кадр.row) {
          return `<div class="doc__row">` + кадр.row.map((src) =>
            `<img src="${src}" alt="${w.title}" ${режим()} decoding="async">`).join("") +
            `</div>`;
        }
        const кадры = Array.isArray(кадр) ? кадр : [кадр];
        const класс = Array.isArray(кадр) ? "doc__figure doc__figure--strip" : "doc__figure";
        return `<figure class="${класс}">` + кадры.map((src) =>
          `<img src="${src}" alt="${w.title}" ${режим()} decoding="async">`).join("") +
          `</figure>`;
      }).join("") +
      (w.url
        ? `<a class="doc__link doc__link--accent" href="${w.url}" target="_blank" rel="noopener"` +
          (w.accent
            ? ` style="background:${w.accent};border-color:${w.accent};color:${контрастныйТекст(w.accent)}"`
            : "") +
          `>смотреть проект ↗</a>`
        : "");
    задатьАкцент(w.accent);
    showOverlay();
  }

  function openPage(key) {
    const p = PAGES[key];
    if (!p) return;
    inner.innerHTML =
      `<p class="doc__num">${p.num}</p>` +
      (p.photo
        ? `<div class="doc__head">` +
            `<h2 class="doc__title">${p.title}</h2>` +
            `<img class="doc__avatar" src="${p.photo}" alt="${p.title.replace(/<br>/g, " ")}" ` +
              `loading="lazy" decoding="async">` +
          `</div>`
        : `<h2 class="doc__title">${p.title}</h2>`) +
      `<p class="doc__facts">${p.facts.map((f) => `<span>${f}</span>`).join("")}</p>` +
      p.text.map((t) => `<p class="doc__text">${t}</p>`).join("") +
      (p.list
        ? `<ul class="doc__list">${p.list.map((r) => r.url
            ? `<li><a href="${r.url}" target="_blank" rel="noopener"><span>${r.label}</span><span>${r.value} ↗</span></a></li>`
            : `<li><span><span>${r.label}</span><span>${r.value}</span></span></li>`).join("")}</ul>`
        : "") +
      (p.buttons
        ? `<div class="doc__buttons">${p.buttons.filter((b) => b.url).map((b) =>
            `<a class="doc__link${b.accent ? " doc__link--accent" : ""}" href="${b.url}" target="_blank" rel="noopener">${b.label} ↗</a>`).join("")}</div>`
        : "");
    задатьАкцент(null);
    showOverlay();
  }

  /* акцент текущей карточки: им красятся ховеры внутри оверлея */
  function задатьАкцент(цвет) {
    overlay.style.setProperty("--card-accent", цвет || "var(--accent)");
  }

  function showOverlay() {
    overlay.hidden = false;
    overlay.scrollTop = 0;
    requestAnimationFrame(() => overlay.classList.add("is-visible"));
    document.body.classList.add("is-open");
  }

  function closeOverlay() {
    if (overlay.hidden) return;
    overlay.classList.remove("is-visible");
    document.body.classList.remove("is-open");
    wake();
    setTimeout(() => { overlay.hidden = true; }, 350);
  }

  addEventListener("resize", wake);
  addEventListener("visibilitychange", wake);

  $("#overlayClose").addEventListener("click", closeOverlay);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) closeOverlay(); });

  document.querySelectorAll("[data-panel]").forEach((el) => {
    el.addEventListener("click", (e) => { e.preventDefault(); openPage(el.dataset.panel); });
  });
})();
