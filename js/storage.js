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

  // 1. Inisialisasi & Koneksi IndexedDB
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

  // 2. Unduh File ZIP dari Google Drive dengan Progress Bar (0% - 100%)
  function downloadZipBuffer(url, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = "arraybuffer";

      xhr.onprogress = (event) => {
        if (event.lengthComputable && typeof onProgress === "function") {
          // 0% - 80% untuk fase unduh jaringan
          const persen = Math.min(80, Math.round((event.loaded / event.total) * 80));
          onProgress(persen, "Mengunduh paket...");
        } else if (typeof onProgress === "function") {
          const mb = (event.loaded / (1024 * 1024)).toFixed(1);
          onProgress(45, `Mengunduh (${mb} MB)...`);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
          // Validasi apakah respons benar-benar file biner ZIP (bukan halaman HTML error GDrive)
          const headerBytes = new Uint8Array(xhr.response.slice(0, 4));
          const isZip = headerBytes[0] === 0x50 && headerBytes[1] === 0x4b; // Signature 'PK'
          if (!isZip) {
            reject(new Error("File dari server bukan arsip ZIP yang valid. Periksa izin berbagi Google Drive."));
            return;
          }
          resolve(xhr.response);
        } else {
          reject(new Error(`Gagal mengunduh paket (HTTP ${xhr.status}).`));
        }
      };

      xhr.onerror = () => {
        reject(new Error("Koneksi terputus saat mengunduh paket soal."));
      };

      xhr.send();
    });
  }

  // 3. Ekstrak ZIP & Simpan ke IndexedDB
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

      // Normalisasi path jika arsip memiliki folder pembungkus di dalamnya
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

  // 4. Ambil Satu Paket Tersimpan dari IndexedDB
  async function ambilPaket(kodeSet) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readonly");
      const req = tx.objectStore(STORE_PAKET).get(kodeSet);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(new Error("Gagal membaca paket lokal."));
    });
  }

  // 5. Daftar Semua Kode Paket yang Sudah Terunduh di HP
  async function daftarPaketTersimpan() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readonly");
      const req = tx.objectStore(STORE_PAKET).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(new Error("Gagal memeriksa daftar paket lokal."));
    });
  }

  // 6. Hapus Paket Secara Manual (atau Auto-Destruct jika diaktifkan)
  async function hapusPaket(kodeSet) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAKET, "readwrite");
      tx.objectStore(STORE_PAKET).delete(kodeSet);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(new Error("Gagal menghapus paket lokal."));
    });
  }

  // 7. Manajemen Blob URL Sementara (Mencegah Kebocoran RAM di HP)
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
      } catch (e) {
        // Abaikan jika sudah terhapus
      }
    }
  }

  // 8. Simpan & Baca Riwayat Ujian (Untuk Mode Review Ulang dari Dashboard)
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

  // 9. Antrean Pengiriman Nilai Offline (localStorage)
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

