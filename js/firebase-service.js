/**
 * Như Ý Edit Studio — Firebase Firestore + LocalStorage Hybrid Data Service
 *
 * - Tự động đồng bộ Cloud Firestore khi có firebaseConfig hợp lệ (từ firebase-config.js hoặc người dùng nhập trong UI).
 * - Tự động fallback mượt sang LocalStorage + bộ dữ liệu mẫu (public/data/*.json) khi chạy offline hoặc chưa cấu hình Firebase.
 */
(function () {
  'use strict';

  const LS_KEYS = {
    config: 'nhuy_firebase_config_v1',
    projects: 'nhuy_local_projects_v1',
    brandKits: 'nhuy_local_brandkits_v1',
    renderLogs: 'nhuy_local_renderlogs_v1'
  };

  function readLS(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeLS(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }

  class NhuYDataService {
    constructor() {
      this.mode = 'local'; // 'local' | 'firebase'
      this.firebaseApp = null;
      this.db = null;
      this.auth = null;
      this.uid = null;
      this.sdk = null;
      this.config = null;
      this.lastError = null;
    }

    getSavedConfig() {
      const fromLS = readLS(LS_KEYS.config, null);
      if (fromLS && fromLS.apiKey && fromLS.projectId) return fromLS;
      const fromWin = window.NHU_Y_FIREBASE_CONFIG;
      if (fromWin && fromWin.apiKey && fromWin.projectId) return fromWin;
      return null;
    }

    async init() {
      const cfg = this.getSavedConfig();
      if (cfg) {
        return this.connectFirebase(cfg, false);
      }
      this.mode = 'local';
      return { ok: true, mode: 'local' };
    }

    async connectFirebase(configObj, persist = true) {
      if (!configObj || !configObj.apiKey || !configObj.projectId) {
        return { ok: false, error: 'Thiếu apiKey hoặc projectId trong firebaseConfig.' };
      }
      try {
        // Dynamically load official Firebase v10 modular SDK from gstatic CDN
        const [appMod, authMod, fsMod] = await Promise.all([
          import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
          import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
          import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js')
        ]);

        const appName = 'nhu-y-studio-' + configObj.projectId;
        const existing = appMod.getApps().find((a) => a.name === appName);
        this.firebaseApp = existing || appMod.initializeApp(configObj, appName);
        this.auth = authMod.getAuth(this.firebaseApp);
        this.db = fsMod.getFirestore(this.firebaseApp);
        this.sdk = { appMod, authMod, fsMod };

        const cred = await authMod.signInAnonymously(this.auth);
        this.uid = cred.user.uid;
        this.config = configObj;
        this.mode = 'firebase';
        this.lastError = null;
        if (persist) writeLS(LS_KEYS.config, configObj);
        return { ok: true, mode: 'firebase', uid: this.uid, projectId: configObj.projectId };
      } catch (err) {
        this.mode = 'local';
        this.lastError = err.message || String(err);
        return {
          ok: false,
          mode: 'local',
          error: 'Không kết nối được Firebase (kiểm tra đã bật Anonymous Auth & Firestore, hoặc môi trường đang chặn mạng ngoài): ' + this.lastError
        };
      }
    }

    disconnectFirebase() {
      try { localStorage.removeItem(LS_KEYS.config); } catch {}
      this.mode = 'local';
      this.db = null;
      this.auth = null;
      this.uid = null;
      this.config = null;
    }

    async fetchJsonData(path, fallback) {
      try {
        const res = await fetch(path);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } catch {
        return fallback;
      }
    }

    async loadCatalogs(embeddedDefaults) {
      const [templates, brandKits, musicPresets, sampleProjects] = await Promise.all([
        this.fetchJsonData('./data/templates.json', embeddedDefaults.templates),
        this.fetchJsonData('./data/brand-kits.json', embeddedDefaults.brandKits),
        this.fetchJsonData('./data/music-presets.json', embeddedDefaults.musicPresets),
        this.fetchJsonData('./data/sample-projects.json', embeddedDefaults.sampleProjects)
      ]);

      // Merge any locally saved custom brand kits
      const localKits = readLS(LS_KEYS.brandKits, []);
      const mergedKits = [...localKits, ...brandKits.filter((b) => !localKits.some((l) => l.id === b.id))];

      // If connected to Firebase, also try pulling Firestore templates/brandKits
      if (this.mode === 'firebase' && this.db && this.sdk) {
        try {
          const { collection, getDocs } = this.sdk.fsMod;
          const [tplSnap, kitSnap] = await Promise.all([
            getDocs(collection(this.db, 'templates')),
            getDocs(collection(this.db, 'brandKits'))
          ]);
          const fbTemplates = tplSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          const fbKits = kitSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          return {
            templates: fbTemplates.length ? fbTemplates : templates,
            brandKits: fbKits.length ? fbKits : mergedKits,
            musicPresets,
            sampleProjects
          };
        } catch {
          // Fallback silently to fetched/embedded catalogs
        }
      }

      return { templates, brandKits: mergedKits, musicPresets, sampleProjects };
    }

    async listProjects(sampleProjects = []) {
      if (this.mode === 'firebase' && this.db && this.sdk && this.uid) {
        try {
          const { collection, query, where, getDocs } = this.sdk.fsMod;
          const [mineSnap, sampleSnap] = await Promise.all([
            getDocs(query(collection(this.db, 'projects'), where('ownerId', '==', this.uid))),
            getDocs(query(collection(this.db, 'projects'), where('isSample', '==', true)))
          ]);
          const map = new Map();
          sampleSnap.docs.forEach((d) => map.set(d.id, { id: d.id, source: 'firebase', ...d.data() }));
          mineSnap.docs.forEach((d) => map.set(d.id, { id: d.id, source: 'firebase', ...d.data() }));
          const list = Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          return list.length ? list : sampleProjects.map((p) => ({ ...p, source: 'sample' }));
        } catch (err) {
          this.lastError = err.message;
        }
      }
      const saved = readLS(LS_KEYS.projects, []);
      const combined = [...saved.map((p) => ({ ...p, source: 'local' }))];
      sampleProjects.forEach((sp) => {
        if (!combined.some((x) => x.id === sp.id)) combined.push({ ...sp, source: 'sample' });
      });
      return combined;
    }

    async saveProject(projectPayload) {
      const id = projectPayload.id || ('proj_' + Date.now());
      const docData = {
        ...projectPayload,
        id,
        ownerId: this.uid || 'local-user',
        isSample: false,
        updatedAt: Date.now()
      };

      if (this.mode === 'firebase' && this.db && this.sdk) {
        const { doc, setDoc } = this.sdk.fsMod;
        await setDoc(doc(this.db, 'projects', id), docData);
        return { ok: true, id, storage: 'firebase' };
      }

      const list = readLS(LS_KEYS.projects, []).filter((p) => p.id !== id);
      list.unshift(docData);
      writeLS(LS_KEYS.projects, list.slice(0, 30));
      return { ok: true, id, storage: 'local' };
    }

    async deleteProject(id) {
      if (this.mode === 'firebase' && this.db && this.sdk) {
        const { doc, deleteDoc } = this.sdk.fsMod;
        await deleteDoc(doc(this.db, 'projects', id));
        return { ok: true };
      }
      const list = readLS(LS_KEYS.projects, []).filter((p) => p.id !== id);
      writeLS(LS_KEYS.projects, list);
      return { ok: true };
    }

    async saveBrandKit(kitPayload) {
      const id = kitPayload.id || ('kit_' + Date.now());
      const docData = {
        ...kitPayload,
        id,
        ownerId: this.uid || 'local-user',
        isDefault: false,
        updatedAt: Date.now()
      };
      if (this.mode === 'firebase' && this.db && this.sdk) {
        const { doc, setDoc } = this.sdk.fsMod;
        await setDoc(doc(this.db, 'brandKits', id), docData);
        return { ok: true, id, storage: 'firebase' };
      }
      const list = readLS(LS_KEYS.brandKits, []).filter((k) => k.id !== id);
      list.unshift(docData);
      writeLS(LS_KEYS.brandKits, list.slice(0, 20));
      return { ok: true, id, storage: 'local' };
    }

    async listRenderLogs() {
      if (this.mode === 'firebase' && this.db && this.sdk && this.uid) {
        try {
          const { collection, query, where, getDocs } = this.sdk.fsMod;
          const snap = await getDocs(query(collection(this.db, 'renderLogs'), where('ownerId', '==', this.uid)));
          return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        } catch {}
      }
      return readLS(LS_KEYS.renderLogs, []);
    }

    async addRenderLog(entry) {
      const id = 'log_' + Date.now();
      const docData = {
        ...entry,
        id,
        ownerId: this.uid || 'local-user',
        createdAt: Date.now()
      };
      if (this.mode === 'firebase' && this.db && this.sdk) {
        try {
          const { doc, setDoc } = this.sdk.fsMod;
          await setDoc(doc(this.db, 'renderLogs', id), docData);
          return { ok: true, storage: 'firebase' };
        } catch {}
      }
      const list = readLS(LS_KEYS.renderLogs, []);
      list.unshift(docData);
      writeLS(LS_KEYS.renderLogs, list.slice(0, 40));
      return { ok: true, storage: 'local' };
    }

    async seedDefaultDataToFirestore(catalogs) {
      if (this.mode !== 'firebase' || !this.db || !this.sdk) {
        return { ok: false, error: 'Cần kết nối Firebase trước khi nạp dữ liệu mẫu.' };
      }
      const { doc, setDoc } = this.sdk.fsMod;
      let count = 0;

      for (const tpl of catalogs.templates || []) {
        await setDoc(doc(this.db, 'templates', tpl.id), tpl);
        count++;
      }
      for (const kit of catalogs.brandKits || []) {
        await setDoc(doc(this.db, 'brandKits', kit.id), { ...kit, ownerId: this.uid, isDefault: true });
        count++;
      }
      for (const trk of catalogs.musicPresets || []) {
        await setDoc(doc(this.db, 'musicPresets', trk.id), trk);
        count++;
      }
      for (const proj of catalogs.sampleProjects || []) {
        await setDoc(doc(this.db, 'projects', proj.id), { ...proj, ownerId: this.uid, isSample: true, updatedAt: Date.now() });
        count++;
      }
      return { ok: true, count };
    }
  }

  window.nhuYDataService = new NhuYDataService();
})();
