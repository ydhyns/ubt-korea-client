/* =========================================================
   MODUL PENYIMPANAN LOKAL (IndexedDB) & EKSTRAKTOR ZIP
   ========================================================= */
const UBTStorage = (() => {
  const DB_NAME = "YSKR_UBT_EPS_TOPIK_DB";
  const DB_VERSION = 1;
  const STORE_PAKET = "paket_soal";
  const STORE_RIWAYAT = "riwayat_ujian";
  const KEY_ANTREAN = "yskr_ubt_antrean_nilai";

  let dbInstance = null;
  let activeBlobUrls = [];

  function openDB() {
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
        resolve(dbInstance);
      };

      request.onerror = () => {
        reject(new Error("Gagal membuka penyimpanan lokal perangkat (IndexedDB)."));
      };
    });
  }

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
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }

  // Unduh File ZIP (Mendukung Jembatan Apps Script Base64 maupun URL Langsung)
  function downloadZipBuffer(url, onProgress) {
    const viaAppsScript = url.indexOf("action=download_zip") !== -1;

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = viaAppsScript ? "text" : "arraybuffer";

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
            const isZip = headerBytes[0] === 0x50 && headerBytes[1] === 0x4b;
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

  async function unduhDanEkstrakPaket(kodeSet, downloadUrl, onProgress) {
    if (typeof JSZip === "undefined") {
      throw new Error("Library JSZip tidak ditemukan. Pastikan js/jszip.min.js terpasang.");
    }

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

    const recordPaket = {
      kode_set: kodeSet,
      judul: (soalJson.metadata && soalJson.metadata.judul) || `Simulasi ${kodeSet}`,
      soal_json: soalJson,
      media_blobs: mediaBlobs,
      ukuran_mb: (arrayBuffer.byteLength / (1024 * 1024)).toFixed(2),
      downloaded_at: new Date().toISOString()
    };

    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readwrite");
      tx.objectStore(STORE_PAKET).put(recordPaket);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new Error("Gagal menyimpan paket ke IndexedDB."));
    });

    if (typeof onProgress === "function") {
      onProgress(100, "Selesai!");
    }

    return recordPaket;
  }

  async function ambilPaket(kodeSet) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readonly");
      const req = tx.objectStore(STORE_PAKET).get(kodeSet);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(new Error("Gagal membaca paket lokal."));
    });
  }

  async function daftarPaketTersimpan() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readonly");
      const req = tx.objectStore(STORE_PAKET).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(new Error("Gagal memeriksa daftar paket lokal."));
    });
  }

  async function hapusPaket(kodeSet) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readwrite");
      tx.objectStore(STORE_PAKET).delete(kodeSet);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(new Error("Gagal menghapus paket lokal."));
    });
  }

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

  async function simpanRiwayatUjian(dataRiwayat) {
    const db = await openDB();
    const record = {
      ...dataRiwayat,
      id: `${dataRiwayat.username}_${dataRiwayat.kode_set}`
    };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_RIWAYAT, "readwrite");
      tx.objectStore(STORE_RIWAYAT).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(new Error("Gagal menyimpan riwayat review."));
    });
  }

  async function ambilRiwayatUjian(username, kodeSet) {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_RIWAYAT, "readonly");
      const req = tx.objectStore(STORE_RIWAYAT).get(`${username}_${kodeSet}`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  function ambilAntreanNilai() {
    try {
      const raw = localStorage.getItem(KEY_ANTREAN);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function tambahAntreanNilai(payload) {
    const list = ambilAntreanNilai();
    list.push(payload);
    localStorage.setItem(KEY_ANTREAN, JSON.stringify(list));
  }

  function simpanAntreanNilai(listBaru) {
    localStorage.setItem(KEY_ANTREAN, JSON.stringify(listBaru));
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
