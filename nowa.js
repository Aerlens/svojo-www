
(function(){
  "use strict";
  function iconSrc(name){ return (window.SVOJO_ASSETS || {})[name] || ""; }
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* --- scena 3D: telefon i karty za myszą/palcem, w spoczynku delikatny auto-ruch --- */
  var stage = document.getElementById("stage"), tilt = document.getElementById("tilt");
  var layers = stage.querySelectorAll("[data-depth]");
  var px = 0, py = 0, cx = 0, cy = 0, pointerUntil = 0, stageVisible = true, sceneRaf = null;
  function sceneFrame(ts){
    sceneRaf = null;
    if (!stageVisible || reduced) return;
    var t = ts / 1000, tx, ty;
    if (ts < pointerUntil){ tx = px; ty = py; }
    else {
      /* żywa głębia bez dotykania: powolne kołysanie sceny */
      tx = Math.sin(t * 0.55) * 0.38;
      ty = Math.cos(t * 0.42) * 0.26;
      /* na telefonie przewijanie dokłada przechył, jak w filmie */
      if (window.innerWidth <= 700){
        var r = stage.getBoundingClientRect();
        var prog = Math.max(-1, Math.min(1, (window.innerHeight / 2 - (r.top + r.height / 2)) / window.innerHeight));
        ty += prog * 0.35;
      }
    }
    cx += (tx - cx) * 0.055; cy += (ty - cy) * 0.055;
    tilt.style.transform = "rotateY(" + (cx * 11.5) + "deg) rotateX(" + (-cy * 8) + "deg)";
    var f = window.innerWidth < 560 ? 0.45 : 0.8;
    for (var i = 0; i < layers.length; i++){
      var d = parseFloat(layers[i].getAttribute("data-depth")) || 20;
      layers[i].style.translate = (cx * d * f) + "px " + (cy * d * 0.7 * f) + "px";
    }
    stage.style.setProperty("--gx", (50 + cx * 34) + "%");
    stage.style.setProperty("--gy", (26 + cy * 26) + "%");
    sceneRaf = requestAnimationFrame(sceneFrame);
  }
  function sceneKick(){ if (!sceneRaf && !reduced && stageVisible) sceneRaf = requestAnimationFrame(sceneFrame); }
  function point(clientX, clientY){
    var r = stage.getBoundingClientRect();
    px = Math.max(-1, Math.min(1, ((clientX - r.left) / r.width - 0.5) * 2));
    py = Math.max(-1, Math.min(1, ((clientY - r.top) / r.height - 0.5) * 2));
    pointerUntil = performance.now() + 2600;
    sceneKick();
  }
  if (reduced){
    tilt.style.transform = "rotateY(-6deg) rotateX(2deg)";
  } else {
    stage.addEventListener("pointermove", function(e){ point(e.clientX, e.clientY); });
    stage.addEventListener("pointerdown", function(e){ point(e.clientX, e.clientY); });
    stage.addEventListener("pointerleave", function(){ pointerUntil = 0; });
    stage.addEventListener("pointercancel", function(){ pointerUntil = 0; });
    if ("IntersectionObserver" in window){
      new IntersectionObserver(function(en){
        stageVisible = en[0].isIntersecting;
        if (stageVisible) sceneKick();
      }, { threshold: 0.02 }).observe(stage);
    }
    sceneKick();
  }

  /* --- wjazd sekcji i liczniki --- */
  var countersDone = false;
  function runCounters(){
    if (countersDone) return; countersDone = true;
    document.querySelectorAll("[data-count]").forEach(function(el){
      var target = parseInt(el.getAttribute("data-count"), 10), start = null;
      if (reduced){ el.textContent = target; return; }
      (function step(ts){
        if (!start) start = ts;
        var p = Math.min(1, (ts - start) / 1400);
        el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3)));
        if (p < 1) requestAnimationFrame(step);
      })(performance.now());
    });
  }
  /* Wejścia sekcji: treść domyślnie widoczna, animacja tylko jako dodatek.
     Każdy element kończy w stanie .done (opacity:1, transform:none) ,
     także przy szybkim przewijaniu, skoku kotwicą, zmianie wysokości
     okna, powrocie w górę i gdy IntersectionObserver w ogóle nie zadziała. */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll(".reveal"));
  function finishReveal(el){
    el.classList.remove("pre", "in");
    el.classList.add("done");
    if (el.querySelector("[data-count]")) runCounters();
  }
  function enterReveal(el){
    if (el.classList.contains("done") || el.classList.contains("in")) return;
    var r = el.getBoundingClientRect();
    /* element już minięty albo wskoczony kotwicą w środek ekranu:
       pokazujemy od razu, bez ani jednej klatki ukrycia */
    if (reduced || r.bottom < 0 || r.top < window.innerHeight * 0.45){
      finishReveal(el);
      return;
    }
    el.classList.add("in");
    if (el.querySelector("[data-count]")) runCounters();
    /* twardy termin końca animacji, niezależny od zdarzeń przeglądarki */
    setTimeout(function(){ finishReveal(el); }, 1150);
  }
  function revealGuard(){
    var pending = false;
    revealEls.forEach(function(el){
      if (el.classList.contains("done")) return;
      pending = true;
      if (el.classList.contains("in")) return;
      var r = el.getBoundingClientRect();
      if (r.bottom < 0) finishReveal(el);
      else if (r.top < window.innerHeight * 0.92) enterReveal(el);
    });
    return pending;
  }
  var guardQueued = false;
  function guardKick(){
    if (guardQueued) return;
    guardQueued = true;
    requestAnimationFrame(function(){ guardQueued = false; revealGuard(); });
  }
  if ("IntersectionObserver" in window && !reduced){
    var io = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if (en.isIntersecting){ enterReveal(en.target); io.unobserve(en.target); }
      });
    }, { threshold: 0.01, rootMargin: "0px 0px -8% 0px" });
    revealEls.forEach(function(el){ io.observe(el); });
  }
  revealEls.forEach(function(el){
    el.addEventListener("animationend", function(e){
      if (e.animationName === "revealIn") finishReveal(el);
    });
  });
  window.addEventListener("scroll", guardKick, { passive: true });
  window.addEventListener("resize", guardKick);
  window.addEventListener("orientationchange", guardKick);
  window.addEventListener("hashchange", function(){
    guardKick(); setTimeout(revealGuard, 350); setTimeout(revealGuard, 850);
  });
  window.addEventListener("pageshow", guardKick);
  window.addEventListener("load", guardKick);
  document.addEventListener("visibilitychange", guardKick);
  window.addEventListener("beforeprint", function(){ revealEls.forEach(finishReveal); });
  document.querySelectorAll('a[href^="#"]').forEach(function(a){
    a.addEventListener("click", function(){
      setTimeout(revealGuard, 60); setTimeout(revealGuard, 400); setTimeout(revealGuard, 900);
    });
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(guardKick);
  /* ostateczny bezpiecznik: okresowy przegląd, aż każda sekcja będzie .done */
  var guardTimer = setInterval(function(){
    if (!revealGuard()) clearInterval(guardTimer);
  }, 500);
  revealGuard();

  /* --- jeden garnek: talerze domowników --- */
  var plates = {
    mama: {
      title: "Talerz mamy, dieta",
      desc: "Ten sam gulasz z kluskami, tylko porcja policzona pod jej cel i więcej warzyw na talerzu.",
      rows: [["Gulasz wieprzowy", "150 g"], ["Kluski śląskie", "3 szt."], ["Surówka z ogórka", "duża porcja"], ["Razem", "ok. 520 kcal"]],
      swap: "Zamiennik Svojo: śmietana w sosie → jogurt grecki, smak zostaje, kalorii mniej."
    },
    tata: {
      title: "Talerz taty, normalnie",
      desc: "Pełna, klasyczna porcja bez ograniczeń. Tata nie musi jeść „dietetycznie” tylko dlatego, że mama jest na diecie.",
      rows: [["Gulasz wieprzowy", "220 g"], ["Kluski śląskie", "6 szt."], ["Surówka z ogórka", "porcja"], ["Razem", "ok. 780 kcal"]],
      swap: "Bez zamienników. Svojo pilnuje tylko, żeby porcja pasowała do jego zapotrzebowania."
    },
    dziecko: {
      title: "Talerz dziecka, alergia na orzechy",
      desc: "Mniejsza porcja dopasowana do wieku, a Svojo sprawdziło skład: w tym obiedzie nie ma orzechów ani ich śladów w przepisie.",
      rows: [["Gulasz wieprzowy", "90 g"], ["Kluski śląskie", "3 szt."], ["Surówka z ogórka", "mała porcja"], ["Alergeny", "brak orzechów"]],
      swap: "Gdyby przepis zawierał orzechy, Svojo odrzuciłoby danie albo zaproponowało bezpieczny zamiennik."
    }
  };
  var plateCard = document.getElementById("plateCard");
  function showPlate(key){
    var p = plates[key];
    var rowIcons = ["garnek", "ziemniaki", "ogorek", key === "dziecko" ? "tarcza" : "waga"];
    var rows = p.rows.map(function(r, i){ return '<div class="plate-row"><span class="pr-name"><img class="ic3d ic-plate" src="' + iconSrc(rowIcons[i]) + '" alt="" aria-hidden="true">' + r[0] + '</span><b>' + r[1] + '</b></div>'; }).join("");
    plateCard.innerHTML = "<h3>" + p.title + "</h3><p>" + p.desc + "</p>" +
      '<div class="plate-rows">' + rows + "</div>" +
      '<p class="swap-note"><img class="ic3d ico" src="data:image/webp;base64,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" alt="" aria-hidden="true" loading="lazy"><span>' + p.swap + "</span></p>";
    plateCard.style.animation = "none"; void plateCard.offsetWidth; plateCard.style.animation = "pop .4s ease";
  }
  document.querySelectorAll(".ptab").forEach(function(btn){
    btn.addEventListener("click", function(){
      document.querySelectorAll(".ptab").forEach(function(b){ b.classList.remove("active"); b.setAttribute("aria-selected", "false"); });
      btn.classList.add("active"); btn.setAttribute("aria-selected", "true");
      showPlate(btn.getAttribute("data-person"));
    });
  });
  showPlate("mama");

  /* --- spiżarnia -> lista zakupów --- */
  var pantry = [
    { name: "Ziemniaki", qty: "2 kg", have: true, icon: "ziemniaki" },
    { name: "Filet z kurczaka", qty: "600 g", have: false, icon: "kurczak" },
    { name: "Marchew", qty: "500 g", have: true, icon: "marchew" },
    { name: "Jogurt naturalny", qty: "400 g", have: false, icon: "jogurt" },
    { name: "Makaron", qty: "500 g", have: true, icon: "makaron" },
    { name: "Pomidory w puszce", qty: "2 szt.", have: false, icon: "pomidory-puszka" },
    { name: "Jajka", qty: "10 szt.", have: true, icon: "jajka" },
    { name: "Ser żółty", qty: "200 g", have: false, icon: "ser" },
    { name: "Ryż", qty: "1 kg", have: true, icon: "ryz" },
    { name: "Brokuł", qty: "1 szt.", have: false, icon: "brokul" },
    { name: "Mleko", qty: "1 l", have: true, icon: "mleko" },
    { name: "Chleb", qty: "1 szt.", have: false, icon: "chleb" },
    { name: "Jabłka", qty: "1 kg", have: true, icon: "jablko" },
    { name: "Papryka", qty: "2 szt.", have: false, icon: "papryka" },
    { name: "Ogórek", qty: "2 szt.", have: true, icon: "ogorek" },
    { name: "Cebula", qty: "500 g", have: false, icon: "cebula" }
  ];
  var pantryBox = document.getElementById("pantryItems"),
      shopList = document.getElementById("shopList"),
      shopCount = document.getElementById("shopCount"),
      shopFoot = document.getElementById("shopFoot");
  function pIcon(item){ return '<img class="ic3d ic-pitem" src="' + iconSrc(item.icon) + '" alt="" aria-hidden="true">'; }
  function renderPantry(){
    pantryBox.innerHTML = "";
    pantry.forEach(function(item, i){
      var b = document.createElement("button");
      b.type = "button";
      b.className = "pitem" + (item.have ? " have" : "");
      b.setAttribute("aria-pressed", item.have ? "true" : "false");
      b.innerHTML = pIcon(item) + '<span>' + item.name + (item.have ? ' · mam' : '') + '</span>';
      b.addEventListener("click", function(){ pantry[i].have = !pantry[i].have; renderPantry(); });
      pantryBox.appendChild(b);
    });
    var missing = pantry.filter(function(i){ return !i.have; });
    var haveCount = pantry.length - missing.length;
    shopCount.textContent = missing.length + (missing.length === 1 ? " produkt" : " produktów");
    if (!missing.length){
      shopList.innerHTML = '<li class="shop-empty">Wszystko masz w domu. W tym tygodniu zakupy nie są potrzebne.</li>';
    } else {
      shopList.innerHTML = missing.map(function(i){
        return '<li><span class="tick"></span><img class="ic3d ic-shopitem" src="' + iconSrc(i.icon) + '" alt="" aria-hidden="true"><span>' + i.name + ' <span style="color:var(--muted);font-weight:600">· ' + i.qty + "</span></span></li>";
      }).join("");
    }
    shopFoot.innerHTML = "Ze spiżarni wykorzystasz <b>" + haveCount + " z " + pantry.length + " produktów</b> potrzebnych do planu na ten tydzień.";
  }
  renderPantry();

  /* --- filtry dań: każde kliknięcie naprawdę zmienia zestaw dań --- */
  var filterLabels = {
    "all": "wszystkie dania",
    "bez-glutenu": "dania bez glutenu",
    "wegetarianskie": "dania wegetariańskie",
    "dla-dzieci": "dania dla dzieci"
  };
  var filterStatus = document.getElementById("filterStatus");
  function dishWord(n){ return n === 1 ? "danie" : (n >= 2 && n <= 4 ? "dania" : "dań"); }
  function applyFilter(f, animate){
    var shown = 0;
    document.querySelectorAll(".dcard").forEach(function(card){
      var tags = (card.getAttribute("data-tags") || "").split(" ").filter(Boolean);
      var show = f === "all" || tags.indexOf(f) !== -1;
      card.classList.toggle("hide", !show);
      if (show){
        var i = shown++;
        if (animate && !reduced && card.animate){
          card.animate([
            { opacity: 0, transform: "perspective(900px) translateY(30px) rotateX(10deg) scale(.95)" },
            { opacity: 1, transform: "perspective(900px) translateY(-4px) rotateX(-2deg) scale(1.01)", offset: 0.65 },
            { opacity: 1, transform: "none" }
          ], { duration: 560, delay: i * 70, easing: "cubic-bezier(.2,.8,.3,1)", fill: "backwards" });
        }
      }
    });
    if (filterStatus){
      filterStatus.innerHTML = "Pokazuję: <b>" + (filterLabels[f] || f) + "</b>" +
        '<span class="fs-count">' + shown + " " + dishWord(shown) + "</span>";
    }
    return shown;
  }
  document.querySelectorAll(".fbtn").forEach(function(btn){
    btn.addEventListener("click", function(){
      document.querySelectorAll(".fbtn").forEach(function(b){
        b.classList.remove("active"); b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("active"); btn.setAttribute("aria-pressed", "true");
      applyFilter(btn.getAttribute("data-filter"), true);
    });
  });
  applyFilter("all", false);

  /* --- przyklejony przycisk beta na telefonie --- */
  var stickyCta = document.getElementById("stickyCta");
  var betaSection = document.getElementById("beta");
  var betaVisible = false;
  function updateSticky(){
    var nearEnd = window.scrollY + window.innerHeight > document.documentElement.scrollHeight - 160;
    stickyCta.classList.toggle("show", !betaVisible && !nearEnd && window.scrollY > 520);
  }
  window.addEventListener("scroll", updateSticky, { passive: true });
  if ("IntersectionObserver" in window && betaSection){
    new IntersectionObserver(function(entries){
      betaVisible = entries[0].isIntersecting;
      updateSticky();
    }, { threshold: 0.12 }).observe(betaSection);
  }
  updateSticky();

  })();


/* ===== WOW: cząsteczki, paralaksa, przechylanie kart, lot produktów ===== */
(function(){
  "use strict";
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia("(pointer: fine)").matches;
  var stage = document.getElementById("stage");
  var hero = stage;

  /* --- nagłówek literami --- */
  var h1 = document.querySelector("h1");
  if (h1 && !reduced){
    h1.setAttribute("aria-label", h1.textContent.trim());
    var originalH1 = h1.innerHTML;
    h1.classList.add("split");
    var idx = 0;
    function splitNode(node){
      var frag = document.createDocumentFragment();
      node.textContent.split(/(\s+)/).forEach(function(part){
        if (!part) return;
        if (/^\s+$/.test(part)){ frag.appendChild(document.createTextNode(" ")); return; }
        var w = document.createElement("span"); w.className = "w"; w.setAttribute("aria-hidden", "true");
        part.split("").forEach(function(ch){
          var s = document.createElement("span"); s.className = "lt"; s.textContent = ch;
          s.style.setProperty("--i", idx++); w.appendChild(s);
        });
        frag.appendChild(w);
      });
      return frag;
    }
    Array.prototype.slice.call(h1.childNodes).forEach(function(node){
      if (node.nodeType === 3) h1.replaceChild(splitNode(node), node);
      else if (node.nodeType === 1){
        var inner = splitNode(node); node.textContent = ""; node.appendChild(inner);
        node.setAttribute("aria-hidden", "true");
      }
    });
    /* po wejściu liter przywróć oryginalny nagłówek: ciągły turkusowy gradient
       na „dla całej rodziny” i pełna widoczność na desktopie i telefonie */
    setTimeout(function(){
      h1.innerHTML = originalH1;
      h1.classList.remove("split");
      h1.removeAttribute("aria-label");
    }, idx * 38 + 1000);
  }

  /* --- cząsteczki światła w hero, reagują na mysz/palec --- */
  var canvas = document.getElementById("particles");
  if (canvas && !reduced && hero){
    var ctx = canvas.getContext("2d");
    var W = 0, H = 0, parts = [], mouse = { x: -9999, y: -9999 }, running = true, rafId = null;
    function sizeCanvas(){
      var r = canvas.getBoundingClientRect();
      var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      W = r.width; H = r.height;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var n = W < 480 ? 44 : (W < 760 ? 58 : 78);
      parts = [];
      for (var i = 0; i < n; i++){
        parts.push({
          x: Math.random() * W, y: Math.random() * H,
          r: 0.8 + Math.random() * 2.1,
          vx: (Math.random() - 0.5) * 0.22, vy: -0.12 - Math.random() * 0.3,
          tw: Math.random() * Math.PI * 2
        });
      }
    }
    function draw(t){
      if (!running){ rafId = null; return; }
      ctx.clearRect(0, 0, W, H);
      var i, j, p;
      for (i = 0; i < parts.length; i++){
        p = parts[i];
        var dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < 16900){ var d = Math.sqrt(d2) || 1, f = (130 - d) / 130 * 0.55; p.x += dx / d * f; p.y += dy / d * f; }
        p.x += p.vx; p.y += p.vy;
        if (p.y < -8){ p.y = H + 8; p.x = Math.random() * W; }
        if (p.x < -8) p.x = W + 8; else if (p.x > W + 8) p.x = -8;
        var a = 0.35 + 0.4 * (0.5 + 0.5 * Math.sin(t / 900 + p.tw));
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(2,251,254," + a.toFixed(3) + ")";
        ctx.shadowColor = "rgba(2,251,254,.9)"; ctx.shadowBlur = 9;
        ctx.fill(); ctx.shadowBlur = 0;
      }
      if (W >= 420){
        ctx.lineWidth = 1;
        for (i = 0; i < parts.length; i++) for (j = i + 1; j < parts.length; j++){
          var a2 = parts[i], b2 = parts[j];
          var lx = a2.x - b2.x, ly = a2.y - b2.y, ld = lx * lx + ly * ly;
          if (ld < 12100){
            ctx.strokeStyle = "rgba(1,222,232," + (0.14 * (1 - ld / 12100)).toFixed(3) + ")";
            ctx.beginPath(); ctx.moveTo(a2.x, a2.y); ctx.lineTo(b2.x, b2.y); ctx.stroke();
          }
        }
      }
      rafId = requestAnimationFrame(draw);
    }
    function startParticles(){ if (!rafId){ running = true; rafId = requestAnimationFrame(draw); } }
    sizeCanvas(); startParticles();
    var resizeTimer = null;
    window.addEventListener("resize", function(){
      clearTimeout(resizeTimer); resizeTimer = setTimeout(sizeCanvas, 180);
    });
    hero.addEventListener("pointermove", function(e){
      var r = canvas.getBoundingClientRect();
      mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
    });
    hero.addEventListener("pointerleave", function(){ mouse.x = -9999; mouse.y = -9999; });
    if ("IntersectionObserver" in window){
      new IntersectionObserver(function(en){
        if (en[0].isIntersecting) startParticles(); else running = false;
      }).observe(hero);
    }
  }

  /* --- refleks światła na telefonie za wskaźnikiem --- */
  if (stage && !reduced){
    stage.addEventListener("pointermove", function(e){
      var r = stage.getBoundingClientRect();
      stage.style.setProperty("--gx", ((e.clientX - r.left) / r.width * 100) + "%");
      stage.style.setProperty("--gy", ((e.clientY - r.top) / r.height * 100) + "%");
    });
  }

  /* bez paralaksy przy przewijaniu: czyste, stabilne przewijanie */
  if ("IntersectionObserver" in window){
    var lineIO = new IntersectionObserver(function(entries){
      entries.forEach(function(en){ if (en.isIntersecting) en.target.classList.add("line-in"); });
    }, { threshold: 0.08 });
    document.querySelectorAll("section").forEach(function(s){ lineIO.observe(s); });
  }

  if (finePointer && !reduced){
    /* magnetyczne przyciski główne */
    document.querySelectorAll(".btn-primary").forEach(function(btn){
      btn.addEventListener("pointermove", function(e){
        var r = btn.getBoundingClientRect();
        btn.style.transform = "translate(" + ((e.clientX - r.left - r.width / 2) * 0.14) + "px," +
          ((e.clientY - r.top - r.height / 2) * 0.22 - 2) + "px)";
      });
      btn.addEventListener("pointerleave", function(){ btn.style.transform = ""; });
    });
  }

  /* --- karty dań przechylają się w 3D za kursorem --- */
  if (finePointer && !reduced){
    document.querySelectorAll(".dcard").forEach(function(card){
      card.addEventListener("pointermove", function(e){
        var r = card.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        card.classList.add("tilting");
        card.style.transform = "translateY(-10px) rotateY(" + ((x - 0.5) * 11) + "deg) rotateX(" + ((0.5 - y) * 9) + "deg)";
        card.style.setProperty("--mx", (x * 100) + "%");
        card.style.setProperty("--my", (y * 100) + "%");
      });
      card.addEventListener("pointerleave", function(){
        card.classList.remove("tilting");
        card.style.transform = "";
      });
    });
  }

  /* --- delikatna paralaksa dużych zdjęć przy przewijaniu (desktop; telefon: zero, czyste przewijanie) --- */
  if (!reduced && window.innerWidth > 920){
    var parImgs = document.querySelectorAll(".pot-photo img, .family-photo img");
    var parTick = false;
    function parUpdate(){
      parTick = false;
      parImgs.forEach(function(img){
        var r = img.parentElement.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) return;
        var prog = (r.top + r.height / 2 - window.innerHeight / 2) / window.innerHeight;
        img.style.transform = "scale(1.12) translateY(" + (prog * -20) + "px)";
      });
    }
    window.addEventListener("scroll", function(){
      if (!parTick){ parTick = true; requestAnimationFrame(parUpdate); }
    }, { passive: true });
    parUpdate();
  }

  /* --- talerz wyskakuje w 3D po zmianie domownika --- */
  var plateCard = document.getElementById("plateCard");
  document.querySelectorAll(".ptab").forEach(function(btn){
    btn.addEventListener("click", function(){
      if (reduced || !plateCard) return;
      plateCard.style.animation = "none"; void plateCard.offsetWidth;
      plateCard.style.animation = "pop3d .65s cubic-bezier(.2,.8,.3,1.15) both";
    });
  });

  /* --- produkt leci ze spiżarni na listę zakupów --- */
  var pantryBox = document.getElementById("pantryItems");
  var shopCard = document.querySelector(".shop-card");
  if (pantryBox && shopCard && !reduced){
    pantryBox.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest(".pitem") : null;
      if (!btn || !btn.classList.contains("have")) return;
      var from = btn.getBoundingClientRect();
      requestAnimationFrame(function(){
        var to = shopCard.getBoundingClientRect();
        var srcImg = btn.querySelector("img");
        var dot = document.createElement(srcImg ? "img" : "div");
        if (srcImg){ dot.src = srcImg.src; dot.alt = ""; dot.className = "fly-icon"; }
        else dot.className = "fly-dot";
        dot.style.left = (from.left + from.width / 2 - 23) + "px";
        dot.style.top = (from.top + from.height / 2 - 23) + "px";
        document.body.appendChild(dot);
        var dx = (to.left + to.width / 2) - (from.left + from.width / 2);
        var dy = (to.top + 46) - (from.top + from.height / 2);
        var anim = dot.animate([
          { transform: "translate(0,0) scale(1) rotate(0deg)", opacity: 1 },
          { transform: "translate(" + (dx * 0.55) + "px," + (dy - 110) + "px) scale(1.3) rotate(-10deg)", opacity: 1, offset: 0.55 },
          { transform: "translate(" + dx + "px," + dy + "px) scale(.4) rotate(8deg)", opacity: 0.3 }
        ], { duration: 760, easing: "cubic-bezier(.3,.7,.3,1)" });
        anim.onfinish = function(){
          dot.remove();
          shopCard.classList.add("pulse");
          setTimeout(function(){ shopCard.classList.remove("pulse"); }, 650);
        };
      });
    }, true);
  }
})();
