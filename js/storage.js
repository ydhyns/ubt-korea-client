/* =========================================================
   MODUL PENYIMPANAN LOKAL (IndexedDB) & EKSTRAKTOR ZIP
   Versi 3: Isolasi Mode (YSKR/LPK) & Username + Timeout XHR
            + Kompatibel Penuh dengan Paket & Antrean Lama
   ========================================================= */
const UBTStorage = (() => {
  const DB_NAME = "YSKR_UBT_EPS_TOPIK_DB";
  const DB_VERSION = 1;
  const STORE_PAKET = "paket_soal";
  const STORE_RIWAYAT = "riwayat_ujian";
  const LEGACY_KEY_ANTREAN = "yskr_ubt_antrean_nilai";
  const DOWNLOAD_TIMEOUT_MS = 120000;

  let dbInstance = null;
  let activeBlobUrls = [];

  // ---------------------------------------------------------
  // Helper Isolasi Mode (yskr / lpk) & Akun Pengguna
  // ---------------------------------------------------------
  function getModeKey() {
    if (window.IS_LPK_MODE) return "lpk";
    try {
      const saved = (localStorage.getItem("ubt_brand_mode") || "yskr").toLowerCase();
      return (saved === "lpk" || saved.startsWith("lpk")) ? "lpk" : "yskr";
    } catch (e) {
      return "yskr";
    }
  }

  function getActiveUsername() {
    try {
      const sessionKey = getModeKey() === "lpk" ? "lpk_ubt_user" : "yskr_ubt_user";
      const raw = sessionStorage.getItem(sessionKey);
      if (!raw) return "anon";
      const parsed = JSON.parse(raw);
      const uname = parsed && parsed.username ? String(parsed.username).trim().toLowerCase() : "";
      return uname || "anon";
    } catch (e) {
      return "anon";
    }
  }

  function normalisasiKodeSet(kodeSet) {
    return String(kodeSet || "").trim().toUpperCase();
  }

  function normalisasiUser(username) {
    const u = String(username || "").trim().toLowerCase();
    return u || getActiveUsername();
  }

  function buatDbKeyPaket(kodeSet) {
    return `${getModeKey()}::${normalisasiKodeSet(kodeSet)}`;
  }

  function buatDbKeyRiwayat(username, kodeSet) {
    return `${getModeKey()}::${normalisasiUser(username)}_${normalisasiKodeSet(kodeSet)}`;
  }

  function getAntreanKey(usernameOverride) {
    return `ubt_antrean_nilai_${getModeKey()}_${normalisasiUser(usernameOverride)}`;
  }

  function bacaJsonStorage(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function tulisJsonStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }

  // ---------------------------------------------------------
  // 1. Inisialisasi & Koneksi IndexedDB
  // ---------------------------------------------------------
  function openDB() {
    if (typeof indexedDB === "undefined") {
      return Promise.reject(new Error("Browser ini tidak mendukung penyimpanan lokal (IndexedDB)."));
    }
    if (dbInstance) return Promise.resolve(dbInstance);

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_PAKET)) {
          db.createObjectStore(STORE_PAKET, { keyPath: "kode_set" });
        }
        if (!db.objectStoreNames.contains(STORE_RIWAYAT)) {
          db.createObjectStore(STORE_RIWAYAT, { keyPath: "id" });
        }
      };

      request.onsuccess = (event) => {
        dbInstance = event.target.result;
        dbInstance.onversionchange = () => {
          try {
            dbInstance.close();
          } catch (e) {}
          dbInstance = null;
        };
        resolve(dbInstance);
      };

      request.onerror = () => {
        reject(new Error("Gagal membuka penyimpanan lokal perangkat (IndexedDB)."));
      };
    });
  }

  // Deteksi tipe MIME agar WebView Android memutar MP3 & gambar dengan lancar
  function deteksiMimeType(path) {
    const lower = path.toLowerCase();
    if (lower.endsWith(".mp3")) return "audio/mpeg";
    if (lower.endsWith(".wav")) return "audio/wav";
    if (lower.endsWith(".ogg")) return "audio/ogg";
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    return "application/octet-stream";
  }

  function base64ToArrayBuffer(base64) {
    const cleanB64 = String(base64 || "").replace(/\s+/g, "");
    const binaryString = atob(cleanB64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }

  // ---------------------------------------------------------
  // 2. Unduh File ZIP (Jembatan Apps Script Base64 / URL Langsung)
  // ---------------------------------------------------------
  function downloadZipBuffer(url, onProgress) {
    const viaAppsScript = url.indexOf("action=download_zip") !== -1;

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = viaAppsScript ? "text" : "arraybuffer";
      xhr.timeout = DOWNLOAD_TIMEOUT_MS;

      xhr.onprogress = (event) => {
        if (event.lengthComputable && typeof onProgress === "function") {
          const persen = Math.min(80, Math.round((event.loaded / event.total) * 80));
          onProgress(persen, "Mengunduh paket...");
        } else if (typeof onProgress === "function") {
          const mb = (event.loaded / (1024 * 1024)).toFixed(1);
          const estimasi = Math.min(78, 15 + Math.round((event.loaded / (14 * 1024 * 1024)) * 63));
          onProgress(estimasi, `Mengunduh paket (${mb} MB)...`);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
          try {
            let arrayBuffer;
            if (viaAppsScript) {
              const resJson = JSON.parse(xhr.responseText);
              if ((resJson.status !== "success" && resJson.status !== "ok") || !resJson.base64) {
                reject(new Error(resJson.message || "Gagal mengambil data paket dari server."));
                return;
              }
              arrayBuffer = base64ToArrayBuffer(resJson.base64);
            } else {
              arrayBuffer = xhr.response;
            }

            const headerBytes = new Uint8Array(arrayBuffer.slice(0, 4));
            const isZip = headerBytes[0] === 0x50 && headerBytes[1] === 0x4b; // Signature 'PK'
            if (!isZip) {
              reject(new Error("File dari server bukan arsip ZIP yang valid."));
              return;
            }
            resolve(arrayBuffer);
          } catch (err) {
            reject(new Error("Gagal memproses respons unduhan dari server."));
          }
        } else {
          reject(new Error(`Gagal mengunduh paket (HTTP ${xhr.status}).`));
        }
      };

      xhr.ontimeout = () => {
        reject(new Error("Waktu unduhan habis. Periksa kestabilan koneksi internet lalu coba lagi."));
      };

      xhr.onerror = () => {
        reject(new Error(
          viaAppsScript
            ? "Gagal menarik Base64 dari server Apps Script (jaringan/CORS terputus)."
            : "Tautan unduhan bukan jembatan Apps Script (terblokir CORS Google Drive)."
        ));
      };

      xhr.send();
    });
  }

  // ---------------------------------------------------------
  // 3. Ekstrak ZIP & Simpan ke IndexedDB (Terisolasi Per Mode)
  // ---------------------------------------------------------
  async function unduhDanEkstrakPaket(kodeSet, downloadUrl, onProgress) {
    if (typeof JSZip === "undefined") {
      throw new Error("Library JSZip tidak ditemukan. Pastikan js/jszip.min.js terpasang.");
    }

    const kodeBersih = normalisasiKodeSet(kodeSet);
    const dbKey = buatDbKeyPaket(kodeBersih);
    const arrayBuffer = await downloadZipBuffer(downloadUrl, onProgress);

    if (typeof onProgress === "function") {
      onProgress(85, "Mengekstrak soal & audio...");
    }

    const zip = await JSZip.loadAsync(arrayBuffer);
    let soalJson = null;
    const mediaBlobs = {};

    const entries = Object.keys(zip.files);
    for (const relPath of entries) {
      const entry = zip.files[relPath];
      if (entry.dir) continue;

      const cleanPath = relPath.replace(/^[^/]+\//, (match) => {
        return match === "img/" || match === "audio/" ? match : "";
      });

      if (cleanPath === "soal.json" || relPath.endsWith("/soal.json")) {
        const teksJson = await entry.async("string");
        soalJson = JSON.parse(teksJson);
      } else if (
        cleanPath.startsWith("img/") ||
        cleanPath.startsWith("audio/") ||
        relPath.includes("/img/") ||
        relPath.includes("/audio/")
      ) {
        const idxSub = relPath.indexOf("img/") !== -1 ? relPath.indexOf("img/") : relPath.indexOf("audio/");
        const finalKey = idxSub !== -1 ? relPath.substring(idxSub) : cleanPath;
        const rawData = await entry.async("arraybuffer");
        const mime = deteksiMimeType(finalKey);
        mediaBlobs[finalKey] = new Blob([rawData], { type: mime });
      }
    }

    if (!soalJson || !Array.isArray(soalJson.daftar_soal)) {
      throw new Error("Struktur soal.json tidak ditemukan atau rusak di dalam arsip ZIP.");
    }

    if (typeof onProgress === "function") {
      onProgress(95, "Menyimpan ke memori aplikasi...");
    }

    const recordSimpan = {
      kode_set: dbKey,
      kode_set_asli: kodeBersih,
      mode: getModeKey(),
      judul: (soalJson.metadata && soalJson.metadata.judul) || `Simulasi ${kodeBersih}`,
      soal_json: soalJson,
      media_blobs: mediaBlobs,
      ukuran_mb: (arrayBuffer.byteLength / (1024 * 1024)).toFixed(2),
      downloaded_at: new Date().toISOString()
    };

    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readwrite");
      tx.objectStore(STORE_PAKET).put(recordSimpan);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new Error("Gagal menyimpan paket ke IndexedDB."));
    });

    if (typeof onProgress === "function") {
      onProgress(100, "Selesai!");
    }

    return { ...recordSimpan, kode_set: kodeBersih };
  }

  // ---------------------------------------------------------
  // 4. Ambil Satu Paket Tersimpan dari IndexedDB
  // ---------------------------------------------------------
  async function ambilPaket(kodeSet) {
    const db = await openDB();
    const kodeBersih = normalisasiKodeSet(kodeSet);
    const dbKey = buatDbKeyPaket(kodeBersih);
    const mode = getModeKey();

    const getByKey = (key) => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readonly");
      const req = tx.objectStore(STORE_PAKET).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(new Error("Gagal membaca paket lokal."));
    });

    let rec = await getByKey(dbKey);
    // Fallback baca kunci lama tanpa prefiks khusus untuk mode YSKR
    if (!rec && mode === "yskr") {
      rec = await getByKey(kodeBersih);
    }
    if (!rec) return null;
    return { ...rec, kode_set: kodeBersih };
  }

  // ---------------------------------------------------------
  // 5. Daftar Kode Paket Tersimpan Khusus Mode Aktif
  // ---------------------------------------------------------
  async function daftarPaketTersimpan() {
    const db = await openDB();
    const mode = getModeKey();
    const prefix = `${mode}::`;

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readonly");
      const req = tx.objectStore(STORE_PAKET).getAllKeys();
      req.onsuccess = () => {
        const allKeys = req.result || [];
        const hasil = new Set();
        allKeys.forEach((rawKey) => {
          const key = String(rawKey || "");
          if (key.startsWith(prefix)) {
            hasil.add(key.slice(prefix.length).toUpperCase());
          } else if (mode === "yskr" && !key.includes("::")) {
            // Kompatibel untuk paket YSKR yang sudah diunduh sebelum pemisahan mode
            hasil.add(key.toUpperCase());
          }
        });
        resolve(Array.from(hasil));
      };
      req.onerror = () => reject(new Error("Gagal memeriksa daftar paket lokal."));
    });
  }

  // ---------------------------------------------------------
  // 6. Hapus Paket Secara Manual (Khusus Mode Aktif)
  // ---------------------------------------------------------
  async function hapusPaket(kodeSet) {
    const db = await openDB();
    const kodeBersih = normalisasiKodeSet(kodeSet);
    const dbKey = buatDbKeyPaket(kodeBersih);
    const mode = getModeKey();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readwrite");
      const store = tx.objectStore(STORE_PAKET);
      store.delete(dbKey);
      if (mode === "yskr") {
        store.delete(kodeBersih);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(new Error("Gagal menghapus paket lokal."));
    });
  }

  // ---------------------------------------------------------
  // 7. Manajemen Blob URL Sementara (Cegah Kebocoran RAM di HP)
  // ---------------------------------------------------------
  function buatBlobUrl(blob) {
    if (!blob) return "";
    const url = URL.createObjectURL(blob);
    activeBlobUrls.push(url);
    return url;
  }

  function bersihkanSemuaBlobUrl() {
    while (activeBlobUrls.length > 0) {
      const url = activeBlobUrls.pop();
      try {
        URL.revokeObjectURL(url);
      } catch (e) {}
    }
  }

  // ---------------------------------------------------------
  // 8. Simpan & Baca Riwayat Ujian (Terisolasi Mode & Akun)
  // ---------------------------------------------------------
  async function simpanRiwayatUjian(dataRiwayat) {
    const db = await openDB();
    const id = buatDbKeyRiwayat(dataRiwayat.username, dataRiwayat.kode_set);
    const record = { ...dataRiwayat, id };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_RIWAYAT, "readwrite");
      tx.objectStore(STORE_RIWAYAT).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(new Error("Gagal menyimpan riwayat review."));
    });
  }

  async function ambilRiwayatUjian(username, kodeSet) {
    const db = await openDB();
    const keyBaru = buatDbKeyRiwayat(username, kodeSet);
    const keyLama = `${username}_${kodeSet}`;

    const getByKey = (key) => new Promise((resolve) => {
      const tx = db.transaction(STORE_RIWAYAT, "readonly");
      const req = tx.objectStore(STORE_RIWAYAT).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });

    const rec = await getByKey(keyBaru);
    if (rec) return rec;
    if (getModeKey() === "yskr") {
      return getByKey(keyLama);
    }
    return null;
  }

  // ---------------------------------------------------------
  // 9. Antrean Nilai Offline (Terisolasi Per Mode & Username)
  // ---------------------------------------------------------
  function ambilAntreanNilai(usernameOverride) {
    const mode = getModeKey();
    const targetUser = normalisasiUser(usernameOverride);
    const scopedKey = getAntreanKey(targetUser);
    const scopedList = bacaJsonStorage(scopedKey);

    // Migrasi aman dari kunci lama global khusus mode YSKR
    if (mode === "yskr") {
      const legacyList = bacaJsonStorage(LEGACY_KEY_ANTREAN);
      if (legacyList.length > 0) {
        const milikAkun = [];
        const sisaLegacy = [];
        legacyList.forEach((item) => {
          const uItem = item && item.username ? String(item.username).trim().toLowerCase() : "";
          if (targetUser === "anon" || !uItem || uItem === targetUser) {
            milikAkun.push(item);
          } else {
            sisaLegacy.push(item);
          }
        });
        if (milikAkun.length > 0) {
          const gabungan = scopedList.concat(milikAkun);
          tulisJsonStorage(scopedKey, gabungan);
          if (sisaLegacy.length > 0) {
            tulisJsonStorage(LEGACY_KEY_ANTREAN, sisaLegacy);
          } else {
            try { localStorage.removeItem(LEGACY_KEY_ANTREAN); } catch (e) {}
          }
          return gabungan;
        }
      }
    }

    return scopedList;
  }

  function tambahAntreanNilai(payload) {
    const uPayload = payload && payload.username ? String(payload.username).trim().toLowerCase() : getActiveUsername();
    const scopedKey = getAntreanKey(uPayload);
    const list = bacaJsonStorage(scopedKey);
    list.push(payload);
    tulisJsonStorage(scopedKey, list);
  }

  function simpanAntreanNilai(listBaru, usernameOverride) {
    const scopedKey = getAntreanKey(usernameOverride);
    tulisJsonStorage(scopedKey, Array.isArray(listBaru) ? listBaru : []);
  }

  return {
    unduhDanEkstrakPaket,
    ambilPaket,
    daftarPaketTersimpan,
    hapusPaket,
    buatBlobUrl,
    bersihkanSemuaBlobUrl,
    simpanRiwayatUjian,
    ambilRiwayatUjian,
    ambilAntreanNilai,
    tambahAntreanNilai,
    simpanAntreanNilai
  };
})();
