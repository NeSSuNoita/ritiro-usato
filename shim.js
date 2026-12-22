/* Ritiro moto usato – versione per telefono: login con Google (Firebase) e "ponte" verso il Realtime Database.
   La pagina è la stessa di claude.ai e chiede claude.use("db" | "user" | "assets" | "dictation"):
   qui le stesse richieste le serve Firebase. Struttura del database:
     ritiri/<id>  = {j: la scheda in JSON, t, by: chi l'ha compilata, a: {at, da} se è archiviata}        config/squadra = {j: responsabili, bloccati, proprietario}
     foto/<id>    = {d: JPEG in base64, t, da}
     comunicazioni/<id> = {j: {testo, by, t} in JSON, t, by}  (le scrive chiunque; le cancella chi le ha scritte o un responsabile)
     autorizzati/<email con le virgole> = {nome, email, admin, venditore, meccanico, proprietario, bloccato}  (chi può entrare e i suoi gruppi)
     utenti/<uid> = {nome, email, nomeScelto, avatar}  (scritto da ciascuno: nome ed email a ogni accesso, nome scelto e foto dal suo profilo)
   Le schede si salvano come testo JSON: così tornano identiche (Firebase toglie le liste vuote). */
(function () {
  firebase.initializeApp(window.FIREBASE_CONFIG);
  const auth = firebase.auth(), rt = firebase.database(), TS = firebase.database.ServerValue.TIMESTAMP;
  const me = () => (auth.currentUser ? auth.currentUser.uid : null);
  // le email non possono fare da chiave nel database (niente punti): mario.rossi@gmail.com -> mario,rossi@gmail,com
  const chiave = e => String(e || "").trim().toLowerCase().replace(/\./g, ",");
  let utenti = {}, autorizzati = {}, mio = null;
  const ascolta = new Set();
  const avvisa = () => ascolta.forEach(f => { try { f(); } catch (e) {} });
  const sonoProp = () => !!(mio && mio.proprietario);
  const propEmail = () => { for (const k in autorizzati) if (autorizzati[k] && autorizzati[k].proprietario) return autorizzati[k].email || ""; return ""; };

  /* ---------- schede e squadra: stessa forma del db di claude.ai ---------- */
  const testo = v => { try { return JSON.parse(v.j); } catch (e) { return null; } };
  // "archiviata" sta fuori dal testo (a = {at, da}): così le regole lasciano archiviare un venditore senza lasciargli cambiare la scheda
  const leggi = v => {
    if (v == null || typeof v.j !== "string") return v == null ? null : v;
    const o = testo(v);
    return o && v.a && v.a.at ? Object.assign(o, { arch: true, archAt: v.a.at, archDa: v.a.da || "" }) : o;
  };
  const pulito = o => JSON.parse(JSON.stringify(o == null ? {} : o));
  function collection(path) {
    const ref = rt.ref(path);
    const doc = id => ({
      id,
      set: async body => {
        const v = { j: JSON.stringify(pulito(body)), t: TS };
        // chi ha compilato la scheda sta anche fuori dal testo: così le regole del database sanno di chi è
        if ((path === "ritiri" || path === "comunicazioni") && body && body.by) v.by = body.by;
        await ref.child(id).set(v);
        if (path === "config" && id === "squadra") await sincronizzaSquadra(body);
      },
      update: async ch => {
        const r = await ref.child(id).transaction(cur => {
          if (cur == null) return; // la scheda non c'è più: non si ricrea a metà
          const c = pulito(ch); let a = cur.a || null;
          if (path === "ritiri" && c.arch === true) { a = { at: c.archAt, da: c.archDa }; delete c.arch; delete c.archAt; delete c.archDa; }
          else if (path === "ritiri" && c.arch === false) a = null;
          const base = typeof cur.j === "string" ? testo(cur) : cur;
          // se non cambia nulla nel testo (solo archiviazione) resta identico
          const v = { j: typeof cur.j === "string" && !Object.keys(c).length ? cur.j : JSON.stringify(Object.assign(base || {}, c)), t: Date.now() };
          if (a) v.a = a;
          if (cur.by != null) v.by = cur.by; // l'autore non cambia mai con una modifica
          return v;
        });
        if (!r || !r.committed) throw new Error("Scheda non trovata");
      },
      delete: () => ref.child(id).remove(),
      get: async () => { const v = leggi((await ref.child(id).get()).val()); return { id, exists: v != null, data: () => v }; }
    });
    return {
      doc,
      onSnapshot(cb, onErr) {
        const cur = new Map(); let coda = [], t = 0, pronto = false;
        const consegna = () => {
          const c = coda; coda = []; t = 0;
          const docs = [...cur].map(([id, v]) => ({ id, data: () => v }));
          cb({ docs, docChanges: () => c, metadata: { fromCache: false }, size: docs.length, empty: !docs.length });
        };
        // i cambi arrivano uno per uno: si consegnano a gruppi, come fa claude.ai
        const push = (type, s) => {
          const v = leggi(s.val());
          if (type === "removed") cur.delete(s.key); else cur.set(s.key, v);
          coda.push({ type, doc: { id: s.key, data: () => v } });
          if (pronto && !t) t = setTimeout(consegna, 40);
        };
        const err = e => { if (onErr) onErr(e); };
        const a = s => push("added", s), m = s => push("modified", s), r = s => push("removed", s);
        ref.on("child_added", a, err); ref.on("child_changed", m, err); ref.on("child_removed", r, err);
        // il primo invio arriva sempre, anche se la raccolta è vuota
        ref.once("value").then(() => { pronto = true; if (!t) t = setTimeout(consegna, 0); }, err);
        return () => { ref.off("child_added", a); ref.off("child_changed", m); ref.off("child_removed", r); };
      }
    };
  }
  const db = { collection };

  // "Rendi responsabile" e "Togli accesso" dell'app valgono anche per l'elenco di chi può entrare
  async function sincronizzaSquadra(body) {
    const capi = Array.isArray(body.capi) ? body.capi : [], bloccati = Array.isArray(body.bloccati) ? body.bloccati : [];
    const upd = {};
    Object.keys(utenti).forEach(uid => {
      const k = chiave(utenti[uid] && utenti[uid].email), a = autorizzati[k];
      if (!a || a.proprietario) return;
      const adm = capi.includes(uid), bl = bloccati.includes(uid);
      if (!!a.admin !== adm) upd[k + "/admin"] = adm;
      if (!!a.bloccato !== bl) upd[k + "/bloccato"] = bl;
    });
    if (Object.keys(upd).length) await rt.ref("autorizzati").update(upd);
  }
  // al primo accesso: chi è stato autorizzato come responsabile lo diventa anche nell'app; il proprietario resta nascosto
  async function sistemaSquadra(uid) {
    if (!mio || !(mio.admin || mio.proprietario)) return;
    const cfg = leggi((await rt.ref("config/squadra").get()).val()) || {};
    const capi = Array.isArray(cfg.capi) ? cfg.capi : [], bloccati = Array.isArray(cfg.bloccati) ? cfg.bloccati : [];
    let cambia = false;
    if (mio.proprietario && cfg.proprietario !== uid) { cfg.proprietario = uid; cambia = true; }
    if (!mio.proprietario && mio.admin && !capi.includes(uid)) { cfg.capi = capi.concat(uid); cambia = true; }
    if (cambia) { cfg.capi = cfg.capi || capi; cfg.bloccati = bloccati; await rt.ref("config/squadra").set({ j: JSON.stringify(cfg), t: TS }); }
    // schede vecchie: l'autore va copiato anche fuori dal testo, altrimenti le regole non lo vedono
    const rit = (await rt.ref("ritiri").get()).val() || {}, up = {};
    Object.keys(rit).forEach(id => { const v = rit[id]; if (v && v.by == null) { const b = (leggi(v) || {}).by; if (b) up[id + "/by"] = b; } });
    if (Object.keys(up).length) await rt.ref("ritiri").update(up);
  }

  /* ---------- chi sei e chi c'è nella squadra ---------- */
  const user = {
    id: async () => me(),
    me: async () => ({ id: me() }),
    isOwner: async () => sonoProp(),
    can: async () => true, // le regole del database decidono chi può scrivere
    profiles: async ids => {
      const r = {};
      (ids || []).forEach(id => { r[id] = { id, name: nomeDi(id) }; });
      return r;
    },
    // la squadra: chi è entrato almeno una volta ed è ancora autorizzato (il proprietario lo vede solo lui)
    search: async () => {
      const pe = propEmail();
      return Object.keys(utenti)
        .filter(u => utenti[u] && autorizzati[chiave(utenti[u].email)])
        .filter(u => sonoProp() || !pe || utenti[u].email !== pe)
        .map(u => ({ id: u, name: nomeDi(u) }));
    }
  };
  // il nome scelto da ciascuno nel suo profilo vale più di quello dell'invito
  function nomeDi(id) { const u = utenti[id]; return (u && (u.nomeScelto || u.nome)) || ""; }

  /* ---------- foto: nel database, e poi salvate sul telefono ---------- */
  const PH = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const fotoUrl = new Map(), inCorso = new Map();
  let cacheP = null;
  const cache = () => cacheP || (cacheP = (window.caches ? caches.open("ritiro-foto") : Promise.resolve(null)).catch(() => null));
  const indirizzo = id => "./__foto/" + encodeURIComponent(id);
  const segno = id => PH + "#fb=" + encodeURIComponent(id);
  function daBase64(b64) {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u], { type: "image/jpeg" });
  }
  function scarica(id) {
    if (fotoUrl.has(id)) return Promise.resolve(fotoUrl.get(id));
    if (inCorso.has(id)) return inCorso.get(id);
    const p = (async () => {
      const c = await cache();
      let b = null;
      if (c) { const hit = await c.match(indirizzo(id)); if (hit) b = await hit.blob(); }
      if (!b) {
        const d = (await rt.ref("foto/" + id + "/d").get()).val();
        if (!d) throw new Error("Foto non trovata");
        b = daBase64(d);
        if (c) c.put(indirizzo(id), new Response(b, { headers: { "Content-Type": "image/jpeg" } })).catch(() => {});
      }
      const u = URL.createObjectURL(b); fotoUrl.set(id, u); return u;
    })();
    inCorso.set(id, p);
    p.catch(() => {}).then(() => inCorso.delete(id));
    return p;
  }
  // le immagini dell'app arrivano con un segnaposto: qui si sostituisce con la foto vera appena c'è
  function sistemaImmagini() {
    document.querySelectorAll('img[src*="#fb="]').forEach(el => {
      const v = el.getAttribute("src"), id = decodeURIComponent(v.split("#fb=")[1] || "");
      if (id) scarica(id).then(u => { if (el.getAttribute("src") === v) el.setAttribute("src", u); }, () => {});
    });
  }
  let giro = 0;
  new MutationObserver(() => { if (!giro) giro = requestAnimationFrame(() => { giro = 0; sistemaImmagini(); }); })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  // "Originale": la foto grande si apre sopra l'app (si scarica solo se la tocchi)
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest('a[href*="#fb="]');
    if (!a) return;
    e.preventDefault();
    const id = decodeURIComponent(a.getAttribute("href").split("#fb=")[1] || "");
    const box = document.createElement("div"); box.className = "fb-zoom";
    box.innerHTML = '<button type="button">Chiudi</button><p>Carico la foto…</p>';
    box.addEventListener("click", () => box.remove());
    document.body.appendChild(box);
    scarica(id).then(u => { box.querySelector("p").outerHTML = '<img alt="Foto originale">'; box.querySelector("img").src = u; },
      () => { box.querySelector("p").textContent = "Foto non disponibile."; });
  }, true);
  const assets = {
    upload: async b => {
      const id = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const d = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.onerror = rej; fr.readAsDataURL(b); });
      await rt.ref("foto/" + id).set({ d, t: TS, da: me() });
      fotoUrl.set(id, URL.createObjectURL(b));
      cache().then(c => c && c.put(indirizzo(id), new Response(b, { headers: { "Content-Type": "image/jpeg" } }))).catch(() => {});
      return { id };
    },
    delete: async id => {
      await rt.ref("foto/" + id).remove();
      cache().then(c => c && c.delete(indirizzo(id))).catch(() => {});
    }
  };

  /* ---------- dettatura: il riconoscimento vocale del telefono, se c'è ---------- */
  function dettatura() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    const fp = new Set(), ff = new Set(), fs = new Set();
    let rec = null;
    const stato = s => fs.forEach(f => f({ state: s }));
    return {
      onPartial: f => { fp.add(f); return () => fp.delete(f); },
      onFinal: f => { ff.add(f); return () => ff.delete(f); },
      onState: f => { fs.add(f); return () => fs.delete(f); },
      start: () => new Promise((res, rej) => {
        rec = new SR(); rec.lang = "it-IT"; rec.interimResults = true; rec.continuous = true;
        rec.onstart = () => { stato("listening"); res(); };
        rec.onresult = e => {
          let p = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const r = e.results[i];
            if (r.isFinal) ff.forEach(f => f({ text: r[0].transcript })); else p += r[0].transcript;
          }
          fp.forEach(f => f({ text: p }));
        };
        rec.onerror = e => { stato("idle"); rej({ code: /not-allowed|service-not-allowed/.test(e.error) ? "not_granted" : e.error }); };
        rec.onend = () => { stato("idle"); rec = null; };
        try { rec.start(); } catch (e) { rej(e); }
      }),
      stop: async () => { if (rec) rec.stop(); }
    };
  }
  let dett;

  window.claude = { use: async n => (n === "dictation" ? (dett === undefined ? (dett = dettatura()) : dett) : ({ db, user, assets })[n] || null) };

  /* ---------- quello che serve solo qui: chi può entrare ---------- */
  window.FB_APP = {
    link: location.origin + location.pathname.replace(/index\.html$/, ""),
    fotoUrl: id => fotoUrl.get(id) || segno(id),
    // autorizzati che non sono ancora entrati (il proprietario non compare)
    invitati: () => {
      const entrati = new Set(Object.values(utenti).map(u => u && u.email));
      return Object.keys(autorizzati).map(k => Object.assign({ k }, autorizzati[k]))
        .filter(a => a.email && !entrati.has(a.email) && !a.proprietario)
        .sort((a, b) => String(a.nome || a.email).localeCompare(String(b.nome || b.email)));
    },
    // gruppi: admin = responsabile, venditore (se manca vale sì: chi c'era prima era venditore), meccanico
    invita: (nome, email, g) => {
      g = typeof g === "object" && g ? g : { admin: !!g };
      return rt.ref("autorizzati/" + chiave(email)).update({ nome: nome || email.split("@")[0], email: email.toLowerCase(), admin: !!g.admin, venditore: g.venditore !== false, meccanico: !!g.meccanico, bloccato: false });
    },
    ruoli: uid => {
      const u = utenti[uid], a = u && autorizzati[chiave(u.email)];
      return a ? { r: !!(a.admin || a.proprietario), v: a.venditore !== false, m: !!a.meccanico } : null;
    },
    setRuolo: (uid, campo, val) => {
      const u = utenti[uid];
      if (!u || !u.email || !/^(venditore|meccanico)$/.test(campo)) return Promise.reject(new Error("utente"));
      return rt.ref("autorizzati/" + chiave(u.email)).update({ [campo]: !!val });
    },
    togliInvito: k => rt.ref("autorizzati/" + k).remove(),
    // profilo: nome scelto e foto (piccola, dentro utenti/<uid>); ognuno può cambiare solo il suo
    profilo: uid => { const u = utenti[uid]; return u ? { nome: u.nomeScelto || "", foto: u.avatar || "" } : null; },
    setProfilo: (nome, foto) => rt.ref("utenti/" + me()).update({ nomeScelto: String(nome || "").slice(0, 40), avatar: String(foto || "") }),
    onChange: f => { ascolta.add(f); return () => ascolta.delete(f); }
  };

  /* ---------- login ---------- */
  let avviata = false;
  function avviaApp() {
    if (avviata) return; avviata = true;
    document.getElementById("login").hidden = true;
    // la pagina parte solo dopo il login: il suo script è conservato come testo
    const s = document.createElement("script");
    s.textContent = document.getElementById("main-js").textContent;
    document.body.appendChild(s);
  }
  const msg = t => { document.getElementById("loginMsg").textContent = t; };
  const primo = (r, fn) => new Promise(res => { let f = true; r.on("value", s => { fn(s.val() || {}); if (f) { f = false; res(); } else avvisa(); }, () => res()); });

  document.addEventListener("DOMContentLoaded", () => {
    const google = new firebase.auth.GoogleAuthProvider();
    google.setCustomParameters({ prompt: "select_account" });
    document.getElementById("loginGoogle").addEventListener("click", async () => {
      msg("Accesso in corso…");
      try { await auth.signInWithPopup(google); }
      catch (err) {
        // finestra bloccata (succede nelle app installate): si passa alla pagina di Google e si torna qui
        if (err && /popup-blocked|operation-not-supported|popup-closed-by-browser/.test(err.code || "")) { await auth.signInWithRedirect(google); return; }
        msg(err && err.code === "auth/popup-closed-by-user" ? "" : "Accesso non riuscito, riprova.");
      }
    });
    auth.getRedirectResult().catch(() => msg("Accesso non riuscito, riprova."));
    auth.onAuthStateChanged(async u => {
      if (!u) { document.getElementById("login").hidden = false; return; }
      const email = String(u.email || "").toLowerCase();
      try {
        // si entra solo se l'email è tra gli autorizzati (li aggiungono i responsabili dall'app)
        const a = (await rt.ref("autorizzati/" + chiave(email)).get()).val();
        if (!a) throw new Error("non autorizzato");
        if (a.bloccato) { document.getElementById("login").hidden = false; msg("Il tuo accesso all'app è stato tolto da un responsabile."); auth.signOut(); return; }
        mio = a;
        const nome = a.nome || String(u.displayName || email).split(" ")[0];
        await rt.ref("utenti/" + u.uid).update({ nome, email });
        await primo(rt.ref("utenti"), v => { utenti = v; });
        await primo(rt.ref("autorizzati"), v => { autorizzati = v; mio = v[chiave(email)] || mio; });
        await sistemaSquadra(u.uid).catch(() => {});
        avviaApp();
      } catch (e) {
        document.getElementById("login").hidden = false;
        msg(`L'account ${email} non è autorizzato a usare l'app. Chiedi a un responsabile di aggiungerlo.`);
        auth.signOut();
      }
    });
  });
})();
