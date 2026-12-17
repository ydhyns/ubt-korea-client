/* =========================================================
   KONFIGURASI UTAMA SERVER API (GOOGLE APPS SCRIPT)
   ========================================================= */
const API_URL_YSKR = "https://script.google.com/macros/s/AKfycbzhfyoIovAHT967k99FEZBasatKeBQwQtRT4jDOvwXj0TdHCIonGj5iJSvXDOO9ULWqjw/exec";
const API_URL_LPK  = "https://script.google.com/macros/s/AKfycbzuyf0XcOgvasY587VmUH720kGkKakQ7-UuHechArfv40c3Eiavwal8GtB-whq2ZfEQ/exec";

function getApiUrl() {
  return window.IS_LPK_MODE ? API_URL_LPK : API_URL_YSKR;
}

/* =========================================================
   STATE GLOBAL APLIKASI
   ========================================================= */
let currentUser = null;
let examState = null;
let reviewState = null;
let timerInterval = null;
let currentAudioPlayState = null;
let laporanDataCache = [];

const globalAudio = document.getElementById("global-audio");

/* =========================================================
   INISIALISASI SAAT HALAMAN DIMUAT
   ========================================================= */
document.addEventListener("DOMContentLoaded", () => {
  terapkanAturanModeLpk();
  pasangEventListener();
  cekSesiTersimpan();
});

function isGuruOrAdmin() {
  if (!currentUser || !currentUser.role) return false;
  const r = currentUser.role.toString().trim().toUpperCase();
  return r === "GURU" || r === "ADMIN_LPK" || r === "ADMIN";
}

function getSessionStorageKey() {
  return window.IS_LPK_MODE ? "lpk_ubt_user" : "yskr_ubt_user";
}

function getCheckpointKey(kodeSet) {
  if (!currentUser || !currentUser.username || !kodeSet) return null;
  const mode = window.IS_LPK_MODE ? "lpk" : "yskr";
  return `ubt_resume_${mode}_${currentUser.username.toLowerCase()}_${kodeSet.toUpperCase()}`;
}

function simpanCheckpointUjian() {
  if (!examState || examState.selesai || !currentUser) return;
  const key = getCheckpointKey(examState.kode_set);
  if (!key) return;
  try {
    const snapshot = {
      kode_set: examState.kode_set,
      tipe_soal: examState.tipe_soal,
      sisa_detik: examState.sisa_detik,
      jawaban_siswa: examState.jawaban_siswa,
      audio_terpakai: examState.audio_terpakai,
      indexAktif: examState.indexAktif,
      pelanggaran_layar: examState.pelanggaran_layar,
      saved_at: Date.now()
    };
    localStorage.setItem(key, JSON.stringify(snapshot));
  } catch (e) {}
}

function muatCheckpointUjian(kodeSet) {
  const key = getCheckpointKey(kodeSet);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.kode_set !== kodeSet || typeof data.sisa_detik !== "number" || data.sisa_detik <= 0) {
      localStorage.removeItem(key);
      return null;
    }
    return data;
  } catch (e) {
    localStorage.removeItem(key);
    return null;
  }
}

function hapusCheckpointUjian(kodeSet) {
  const key = getCheckpointKey(kodeSet);
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch (e) {}
}

function terapkanAturanModeLpk() {
  const params = new URLSearchParams(window.location.search);
  const modeParam = (params.get("mode") || params.get("lpk") || "").toLowerCase();

  if (modeParam === "lpk" || modeParam.startsWith("lpk")) {
    localStorage.setItem("ubt_brand_mode", "lpk");
  } else if (modeParam === "yskr") {
    localStorage.setItem("ubt_brand_mode", "yskr");
  }

  const brandAktif = (
    window.UBT_MODE ||
    localStorage.getItem("ubt_brand_mode") ||
    "yskr"
  ).toLowerCase();
  const isLpk = brandAktif === "lpk" || brandAktif.startsWith("lpk");

  window.UBT_MODE = isLpk ? "lpk" : "yskr";
  window.IS_LPK_MODE = isLpk;

  if (document.body) {
    if (isLpk) {
      document.body.classList.add("mode-lpk");
    } else {
      document.body.classList.remove("mode-lpk");
    }
  }

  if (isLpk) {
    const btnPembahasan = document.getElementById("btn-buka-pembahasan");
    if (btnPembahasan) btnPembahasan.remove();
  }
}

function cekSesiTersimpan() {
  const key = getSessionStorageKey();
  const raw = sessionStorage.getItem(key);
  if (raw) {
    try {
      currentUser = JSON.parse(raw);
      bukaDashboard();
      return;
    } catch (e) {
      sessionStorage.removeItem(key);
    }
  }
  tampilkanView("view-login");
}

function tampilkanView(viewId) {
  document.querySelectorAll(".view").forEach((el) => el.classList.add("hidden"));
  const target = document.getElementById(viewId);
  if (target) target.classList.remove("hidden");

  if (viewId === "view-ujian") {
    window.location.hash = "ujian";
  } else if (window.location.hash === "#ujian") {
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}

/* =========================================================
   PENDAFTARAN EVENT LISTENER UI
   ========================================================= */
function pasangEventListener() {
  const formLogin = document.getElementById("form-login");
  if (formLogin) formLogin.addEventListener("submit", handleLoginSubmit);

  const btnTogglePass = document.getElementById("btn-toggle-pass");
  if (btnTogglePass && typeof window.toggleSandi !== "function") {
    btnTogglePass.addEventListener("click", () => {
      const inp = document.getElementById("input-password");
      if (inp) inp.type = inp.type === "password" ? "text" : "password";
    });
  }

  const btnKeluarLogin = document.getElementById("btn-keluar-login");
  if (btnKeluarLogin) btnKeluarLogin.addEventListener("click", keluarAplikasi);

  const btnKeluarDash = document.getElementById("btn-keluar-dash");
  if (btnKeluarDash) btnKeluarDash.addEventListener("click", keluarAplikasi);

  const btnLogout = document.getElementById("btn-logout");
  if (btnLogout) {
    btnLogout.addEventListener("click", () => {
      sessionStorage.removeItem(getSessionStorageKey());
      currentUser = null;
      tampilkanView("view-login");
    });
  }

  const btnRefresh = document.getElementById("btn-refresh-katalog");
  if (btnRefresh) btnRefresh.addEventListener("click", muatDaftarPaket);

  const btnAntrean = document.getElementById("btn-kirim-antrean");
  if (btnAntrean) btnAntrean.addEventListener("click", sinkronkanAntreanNilai);

  // Tombol Laporan Guru / Admin
  const btnBukaLaporan = document.getElementById("btn-buka-laporan");
  if (btnBukaLaporan) btnBukaLaporan.addEventListener("click", bukaHalamanLaporan);

  const btnTutupLaporan = document.getElementById("btn-tutup-laporan");
  if (btnTutupLaporan) btnTutupLaporan.addEventListener("click", () => tampilkanView("view-dashboard"));

  const btnRefreshLaporan = document.getElementById("btn-refresh-laporan");
  if (btnRefreshLaporan) btnRefreshLaporan.addEventListener("click", muatDataLaporan);

  const filterKelas = document.getElementById("filter-lap-kelas");
  if (filterKelas) filterKelas.addEventListener("change", muatDataLaporan);

  const filterPaket = document.getElementById("filter-lap-paket");
  if (filterPaket) filterPaket.addEventListener("change", muatDataLaporan);

  const btnCetakLapPdf = document.getElementById("btn-cetak-lap-pdf");
  if (btnCetakLapPdf) btnCetakLapPdf.addEventListener("click", cetakLaporanPDF);

  const btnCetakLapDoc = document.getElementById("btn-cetak-lap-doc");
  if (btnCetakLapDoc) btnCetakLapDoc.addEventListener("click", eksporLaporanDOCX);

  // Modal Detail Jawaban Siswa
  const btnTutupDetail = document.getElementById("btn-tutup-detail-jwb");
  if (btnTutupDetail) {
    btnTutupDetail.addEventListener("click", () => {
      document.getElementById("modal-detail-jawaban").classList.add("hidden");
    });
  }
  const btnOkDetail = document.getElementById("btn-ok-detail-jwb");
  if (btnOkDetail) {
    btnOkDetail.addEventListener("click", () => {
      document.getElementById("modal-detail-jawaban").classList.add("hidden");
    });
  }

  // Navigasi Ruang Ujian
  const btnPrev = document.getElementById("btn-prev");
  if (btnPrev) btnPrev.addEventListener("click", () => {
    if (examState) pindahSoal(examState.indexAktif - 1);
  });

  const btnNext = document.getElementById("btn-next");
  if (btnNext) btnNext.addEventListener("click", () => {
    if (examState) pindahSoal(examState.indexAktif + 1);
  });

  const btnSelesai = document.getElementById("btn-selesai");
  if (btnSelesai) btnSelesai.addEventListener("click", konfirmasiSelesaiUjian);

  const btnBukaGrid = document.getElementById("btn-buka-grid");
  if (btnBukaGrid) btnBukaGrid.addEventListener("click", bukaModalGrid);

  const btnTutupGrid = document.getElementById("btn-tutup-grid");
  if (btnTutupGrid) {
    btnTutupGrid.addEventListener("click", () => {
      const modalGrid = document.getElementById("modal-grid");
      if (modalGrid) modalGrid.classList.add("hidden");
    });
  }

  // Layar Hasil Akhir
  const btnBukaReview = document.getElementById("btn-buka-review");
  if (btnBukaReview) btnBukaReview.addEventListener("click", () => mulaiModeReview(false));

  const btnBukaPembahasan = document.getElementById("btn-buka-pembahasan");
  if (btnBukaPembahasan) {
    if (window.IS_LPK_MODE) {
      btnBukaPembahasan.remove();
    } else {
      btnBukaPembahasan.addEventListener("click", () => mulaiModeReview(true));
    }
  }

  const btnKeDash = document.getElementById("btn-ke-dashboard");
  if (btnKeDash) {
    btnKeDash.addEventListener("click", () => {
      hentikanAudio();
      UBTStorage.bersihkanSemuaBlobUrl();
      examState = null;
      reviewState = null;
      bukaDashboard();
    });
  }

  // Navigasi Layar Review & Pembahasan
  const btnRevPrev = document.getElementById("btn-rev-prev");
  if (btnRevPrev) btnRevPrev.addEventListener("click", () => {
    if (reviewState) renderSoalReview(reviewState.indexAktif - 1);
  });

  const btnRevNext = document.getElementById("btn-rev-next");
  if (btnRevNext) btnRevNext.addEventListener("click", () => {
    if (reviewState) renderSoalReview(reviewState.indexAktif + 1);
  });

  const btnTutupReview = document.getElementById("btn-tutup-review");
  if (btnTutupReview) {
    btnTutupReview.addEventListener("click", () => {
      hentikanAudio();
      tampilkanView("view-hasil");
    });
  }

  if (globalAudio) {
    globalAudio.addEventListener("ended", () => {
      if (currentAudioPlayState && typeof currentAudioPlayState.onEnded === "function") {
        currentAudioPlayState.onEnded();
      }
      currentAudioPlayState = null;
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) simpanCheckpointUjian();
    handlePelanggaranLayar();
  });
  window.addEventListener("pagehide", simpanCheckpointUjian);
  window.addEventListener("beforeunload", simpanCheckpointUjian);

  const soalImg = document.getElementById("soal-gambar");
  if (soalImg) {
    soalImg.addEventListener("click", (e) => {
      if (e.target && e.target.src) bukaModalZoom(e.target.src);
    });
  }

  const revImg = document.getElementById("rev-gambar");
  if (revImg) {
    revImg.addEventListener("click", (e) => {
      if (e.target && e.target.src) bukaModalZoom(e.target.src);
    });
  }

  const btnTutupZoom = document.getElementById("btn-tutup-zoom");
  if (btnTutupZoom) {
    btnTutupZoom.addEventListener("click", () => {
      const modalZoom = document.getElementById("modal-zoom");
      if (modalZoom) modalZoom.classList.add("hidden");
    });
  }

  const modalZoom = document.getElementById("modal-zoom");
  if (modalZoom) {
    modalZoom.addEventListener("click", (e) => {
      if (e.target && e.target.id === "modal-zoom") {
        modalZoom.classList.add("hidden");
      }
    });
  }

  const btnZoomToggle = document.getElementById("btn-zoom-toggle");
  if (btnZoomToggle) btnZoomToggle.addEventListener("click", togglePerbesaranZoom);

  const zoomImgTarget = document.getElementById("zoom-img-target");
  if (zoomImgTarget) zoomImgTarget.addEventListener("click", togglePerbesaranZoom);
}

function keluarAplikasi() {
  if (window.AndroidApp && typeof window.AndroidApp.keluar === "function") {
    window.AndroidApp.keluar();
  } else {
    tampilkanModalAlert("Info", "Gunakan tombol tutup browser atau keluar dari aplikasi Android.");
  }
}

/* =========================================================
   MODUL 1: LOGIN & DASHBOARD PAKET
   ========================================================= */
async function handleLoginSubmit(e) {
  e.preventDefault();
  const username = document.getElementById("input-username").value.trim();
  const password = document.getElementById("input-password").value.trim();
  const errBox = document.getElementById("login-error");
  const btnLogin = document.getElementById("btn-login");

  errBox.classList.add("hidden");
  btnLogin.disabled = true;
  btnLogin.innerText = "Memverifikasi akun...";

  try {
    const url = `${getApiUrl()}?action=login&username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
    const res = await fetch(url);
    const data = await res.json();

    const isSuksesLogin = data.status === "success" || data.status === "ok";
    if (isSuksesLogin && data.user) {
      currentUser = data.user;
      if (!Array.isArray(currentUser.paket)) {
        currentUser.paket = Array.isArray(data.paket_tersedia)
          ? data.paket_tersedia
          : (Array.isArray(currentUser.paket_tersedia) ? currentUser.paket_tersedia : []);
      }
      sessionStorage.setItem(getSessionStorageKey(), JSON.stringify(currentUser));
      bukaDashboard();
    } else {
      errBox.innerText = data.message || "Gagal masuk. Periksa kembali username dan password.";
      errBox.classList.remove("hidden");
    }
  } catch (err) {
    errBox.innerText = "Tidak dapat terhubung ke server. Periksa koneksi internet Anda.";
    errBox.classList.remove("hidden");
  } finally {
    btnLogin.disabled = false;
    btnLogin.innerText = "MASUK UJIAN";
  }
}

async function bukaDashboard() {
  terapkanAturanModeLpk();
  tampilkanView("view-dashboard");
  document.getElementById("dash-nama-siswa").innerText = currentUser.nama_lengkap;
  document.getElementById("dash-username").innerText = currentUser.username;

  const kelasRoleEl = document.getElementById("dash-kelas-role");
  if (kelasRoleEl) {
    const roleLabel = currentUser.role || "SISWA";
    const kelasLabel = currentUser.kelas || "";
    kelasRoleEl.innerText = kelasLabel ? `${roleLabel} • ${kelasLabel}` : roleLabel;
  }

  // Tampilkan tombol Rekap Nilai Kelas khusus GURU / ADMIN_LPK
  const panelGuru = document.getElementById("panel-guru-actions");
  if (panelGuru) {
    panelGuru.classList.toggle("hidden", !isGuruOrAdmin());
  }

  cekAntreanOffline();
  await muatDaftarPaket();

  // Auto-resume otomatis jika ada ujian yang terputus
  const daftarDiizinkan = currentUser.paket || [];
  const tersimpanKeys = await UBTStorage.daftarPaketTersimpan();
  for (const pkt of daftarDiizinkan) {
    const kode = pkt.kode_set;
    if (tersimpanKeys.includes(kode) && muatCheckpointUjian(kode)) {
      await mulaiUjianDariLokal(kode);
      return;
    }
  }
}

function cekAntreanOffline() {
  const antrean = UBTStorage.ambilAntreanNilai();
  const banner = document.getElementById("banner-antrean");
  if (antrean.length > 0) {
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

async function sinkronkanAntreanNilai() {
  const btn = document.getElementById("btn-kirim-antrean");
  btn.disabled = true;
  btn.innerText = "Mengirim...";

  const antrean = UBTStorage.ambilAntreanNilai();
  const sisaGagal = [];

  for (const item of antrean) {
    const sukses = await kirimSkorKeServer(item);
    if (!sukses) sisaGagal.push(item);
  }

  UBTStorage.simpanAntreanNilai(sisaGagal);
  cekAntreanOffline();
  btn.disabled = false;
  btn.innerText = "Kirim Sekarang";

  if (sisaGagal.length === 0) {
    tampilkanModalAlert("Berhasil", "Semua hasil ujian tertunda berhasil dikirim ke server.");
  } else {
    tampilkanModalAlert("Gagal", "Sebagian data masih gagal terkirim. Coba lagi saat sinyal stabil.");
  }
}

async function muatDaftarPaket() {
  const container = document.getElementById("list-paket");
  container.innerHTML = `<div class="loading-box">Memeriksa penyimpanan lokal...</div>`;

  const daftarDiizinkan = currentUser.paket || [];
  if (daftarDiizinkan.length === 0) {
    container.innerHTML = `<div class="card text-center">Belum ada paket soal yang diaktifkan untuk akun Anda.</div>`;
    return;
  }

  const tersimpanKeys = await UBTStorage.daftarPaketTersimpan();
  container.innerHTML = "";

  for (const pkt of daftarDiizinkan) {
    const kode = pkt.kode_set;
    const sudahUnduh = tersimpanKeys.includes(kode);
    const tipeSet = hitungTipePaket(currentUser.username, kode);

    const card = document.createElement("div");
    card.className = "paket-item";
    card.id = `card-paket-${kode}`;

    card.innerHTML = `
      <div class="paket-top">
        <span class="paket-kode">${kode}</span>
        <span class="badge ${sudahUnduh ? "badge-read" : "badge-list"}">
          ${sudahUnduh ? "SIAP OFFLINE" : "BELUM DIUNDUH"}
        </span>
      </div>
      <div class="paket-meta">
        Ukuran: ~${pkt.ukuran_mb || 10} MB • Varian Soal: Tipe ${tipeSet}
      </div>
      <div id="prog-wrap-${kode}" class="progress-wrap hidden">
        <div id="prog-bar-${kode}" class="progress-bar"></div>
      </div>
      <div id="prog-text-${kode}" class="sub-text hidden" style="margin-bottom:8px;"></div>
      <div class="paket-actions" id="actions-${kode}"></div>
      <div class="paket-print-row hidden" id="print-row-${kode}"></div>
    `;

    container.appendChild(card);
    renderTombolPaket(kode, pkt.tersedia_di_server, sudahUnduh);
  }
}

function renderTombolPaket(kode, tersediaServer, sudahUnduh) {
  const actBox = document.getElementById(`actions-${kode}`);
  const printRow = document.getElementById(`print-row-${kode}`);
  actBox.innerHTML = "";
  if (printRow) {
    printRow.innerHTML = "";
    printRow.classList.add("hidden");
  }

  if (sudahUnduh) {
    const btnMulai = document.createElement("button");
    btnMulai.className = "btn btn-success";
    btnMulai.innerText = "▶ Mulai Ujian";
    btnMulai.onclick = () => mulaiUjianDariLokal(kode);

    const btnHapus = document.createElement("button");
    btnHapus.className = "btn btn-light-border";
    btnHapus.style.flex = "0.45";
    btnHapus.innerText = "🗑 Hapus";
    btnHapus.onclick = () => konfirmasiHapusPaket(kode);

    actBox.appendChild(btnMulai);
    actBox.appendChild(btnHapus);

    // Tambah tombol Cetak Soal Tipe 1 (Standar) khusus GURU / ADMIN_LPK
    if (isGuruOrAdmin() && printRow) {
      printRow.classList.remove("hidden");

      const btnPdf = document.createElement("button");
      btnPdf.type = "button";
      btnPdf.className = "btn btn-sm btn-outline";
      btnPdf.innerText = "🖨 Soal T1 (PDF)";
      btnPdf.onclick = () => cetakSoalTipe1(kode, "pdf");

      const btnDoc = document.createElement("button");
      btnDoc.type = "button";
      btnDoc.className = "btn btn-sm btn-accent";
      btnDoc.innerText = "📄 Soal T1 (DOCX)";
      btnDoc.onclick = () => cetakSoalTipe1(kode, "doc");

      printRow.appendChild(btnPdf);
      printRow.appendChild(btnDoc);
    }
  } else {
    const btnUnduh = document.createElement("button");
    btnUnduh.className = "btn btn-primary";
    btnUnduh.disabled = !tersediaServer;
    btnUnduh.innerText = tersediaServer ? "⬇ Unduh Paket Soal" : "Belum Tersedia di Server";
    btnUnduh.onclick = () => prosesUnduhPaket(kode, btnUnduh);
    actBox.appendChild(btnUnduh);
  }
}

async function prosesUnduhPaket(kodeSet, btnElement) {
  btnElement.disabled = true;
  const progWrap = document.getElementById(`prog-wrap-${kodeSet}`);
  const progBar = document.getElementById(`prog-bar-${kodeSet}`);
  const progText = document.getElementById(`prog-text-${kodeSet}`);

  progWrap.classList.remove("hidden");
  progText.classList.remove("hidden");
  progBar.style.width = "5%";
  progText.innerText = "Meminta izin unduhan ke server...";

  try {
    const urlApi = `${getApiUrl()}?action=get_download_url&username=${encodeURIComponent(currentUser.username)}&kode_set=${encodeURIComponent(kodeSet)}`;
    const res = await fetch(urlApi);
    const info = await res.json();

    if ((info.status !== "success" && info.status !== "ok") || !info.download_url) {
      throw new Error(info.message || "Gagal mendapatkan tautan unduhan.");
    }

    await UBTStorage.unduhDanEkstrakPaket(kodeSet, info.download_url, (persen, label) => {
      progBar.style.width = `${persen}%`;
      progText.innerText = `${label} (${persen}%)`;
    });

    await muatDaftarPaket();
  } catch (err) {
    progWrap.classList.add("hidden");
    progText.classList.add("hidden");
    btnElement.disabled = false;
    tampilkanModalAlert("Unduhan Gagal", err.message);
  }
}

function konfirmasiHapusPaket(kodeSet) {
  tampilkanModalKonfirmasi(
    "Hapus Paket Lokal?",
    `File soal dan audio ${kodeSet} akan dihapus dari memori HP. Anda dapat mengunduhnya kembali kapan saja.`,
    async () => {
      hapusCheckpointUjian(kodeSet);
      await UBTStorage.hapusPaket(kodeSet);
      await muatDaftarPaket();
    }
  );
}

/* =========================================================
   MODUL 2: ROTASI TIPE SOAL & PENGACAKAN 40 OPSI
   ========================================================= */
function hitungTipePaket(username, kodeSet) {
  const gabungan = `${username.toLowerCase()}_${kodeSet.toUpperCase()}`;
  let hash = 0;
  for (let i = 0; i < gabungan.length; i++) {
    hash = (hash * 31 + gabungan.charCodeAt(i)) >>> 0;
  }
  return (hash % 4) + 1;
}

function acakArrayDenganSeed(arr, seedAngka) {
  const hasil = [...arr];
  let s = seedAngka || 12345;
  for (let i = hasil.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [hasil[i], hasil[j]] = [hasil[j], hasil[i]];
  }
  return hasil;
}

async function mulaiUjianDariLokal(kodeSet) {
  const paket = await UBTStorage.ambilPaket(kodeSet);
  if (!paket) {
    tampilkanModalAlert("Error", "Data paket tidak ditemukan di memori lokal.");
    return;
  }

  terapkanAturanModeLpk();
  UBTStorage.bersihkanSemuaBlobUrl();
  const soalJson = paket.soal_json;
  const mediaBlobs = paket.media_blobs || {};
  const meta = soalJson.metadata || {};

  const mediaUrls = {};
  for (const pathKey of Object.keys(mediaBlobs)) {
    mediaUrls[pathKey] = UBTStorage.buatBlobUrl(mediaBlobs[pathKey]);
  }

  const tipeAktif = hitungTipePaket(currentUser.username, kodeSet);
  const urutanId = (soalJson.peta_tipe && soalJson.peta_tipe[String(tipeAktif)]) ||
    soalJson.daftar_soal.map((s) => s.id_asli);

  const mapSoalAsli = {};
  soalJson.daftar_soal.forEach((s) => {
    mapSoalAsli[s.id_asli] = s;
  });

  const daftarSoalSesi = urutanId.map((idAsli, idxTampil) => {
    const asli = mapSoalAsli[idAsli];
    const seedOpsi = (tipeAktif * 1000) + (idAsli * 17) + currentUser.username.length;
    const indeksAwal = [0, 1, 2, 3];
    const indeksAcak = acakArrayDenganSeed(indeksAwal, seedOpsi);

    const opsiTampil = indeksAcak.map((idxLama) => asli.opsi[idxLama]);
    const kunciBaru = indeksAcak.indexOf(asli.kunci);

    return {
      no_tampil: idxTampil + 1,
      id_asli: asli.id_asli,
      bagian: asli.bagian,
      instruksi: asli.instruksi,
      teks_soal: asli.teks_soal,
      gambar_url: asli.gambar_soal ? (mediaUrls[asli.gambar_soal] || "") : "",
      audio_url: asli.audio_soal ? (mediaUrls[asli.audio_soal] || "") : "",
      mode_opsi: asli.mode_opsi,
      opsi_tampil: opsiTampil,
      opsi_audio_urls: asli.mode_opsi === "audio_opsi"
        ? opsiTampil.map((pathMp3) => mediaUrls[pathMp3] || "")
        : [],
      opsi_gambar_urls: asli.mode_opsi === "gambar"
        ? opsiTampil.map((pathImg) => mediaUrls[pathImg] || "")
        : [],
      kunci_benar: kunciBaru
    };
  });

  const checkpoint = muatCheckpointUjian(kodeSet);
  const validCheckpoint = checkpoint &&
    Array.isArray(checkpoint.jawaban_siswa) &&
    checkpoint.jawaban_siswa.length === daftarSoalSesi.length;

  examState = {
    kode_set: kodeSet,
    tipe_soal: tipeAktif,
    bobot_per_soal: Number(meta.bobot_per_soal) || 2.5,
    nilai_lulus: Number(meta.nilai_lulus) || 80,
    batas_putar: Number(meta.batas_putar_audio) || 1,
    sisa_detik: validCheckpoint ? checkpoint.sisa_detik : (Number(meta.durasi_menit) || 50) * 60,
    soal_list: daftarSoalSesi,
    jawaban_siswa: validCheckpoint ? checkpoint.jawaban_siswa : new Array(daftarSoalSesi.length).fill(null),
    audio_terpakai: validCheckpoint && checkpoint.audio_terpakai ? checkpoint.audio_terpakai : {},
    indexAktif: validCheckpoint && typeof checkpoint.indexAktif === "number"
      ? Math.min(Math.max(0, checkpoint.indexAktif), daftarSoalSesi.length - 1)
      : 0,
    pelanggaran_layar: validCheckpoint && typeof checkpoint.pelanggaran_layar === "number"
      ? checkpoint.pelanggaran_layar
      : 0,
    selesai: false
  };

  simpanCheckpointUjian();
  document.getElementById("exam-tipe-badge").innerText = `Tipe ${tipeAktif}`;
  tampilkanView("view-ujian");
  mulaiTimerUjian();
  pindahSoal(examState.indexAktif);
}

/* =========================================================
   MODUL 3: RENDER SOAL, PEMUTAR AUDIO 1X, & TIMER
   ========================================================= */
function pindahSoal(indexBaru) {
  if (!examState || indexBaru < 0 || indexBaru >= examState.soal_list.length) return;
  hentikanAudio();
  examState.indexAktif = indexBaru;
  simpanCheckpointUjian();

  const s = examState.soal_list[indexBaru];
  const total = examState.soal_list.length;

  document.getElementById("exam-nomor").innerText = `${s.no_tampil} / ${total}`;
  const badgeBagian = document.getElementById("exam-bagian");
  badgeBagian.innerText = s.bagian.toUpperCase();
  badgeBagian.className = `badge ${s.bagian === "Reading" ? "badge-read" : "badge-list"}`;

  document.getElementById("soal-instruksi").innerHTML = s.instruksi || "";

  const teksEl = document.getElementById("soal-teks");
  if (s.teks_soal) {
    teksEl.innerHTML = s.teks_soal;
    teksEl.classList.remove("hidden");
  } else {
    teksEl.classList.add("hidden");
  }

  const imgWrap = document.getElementById("soal-gambar-wrap");
  if (s.gambar_url) {
    document.getElementById("soal-gambar").src = s.gambar_url;
    imgWrap.classList.remove("hidden");
  } else {
    imgWrap.classList.add("hidden");
  }

  const audioWrap = document.getElementById("soal-audio-wrap");
  if (s.audio_url) {
    audioWrap.classList.remove("hidden");
    const kunciAudio = `soal_${s.id_asli}`;
    const sudahDiputar = (examState.audio_terpakai[kunciAudio] || 0) >= examState.batas_putar;
    const btnPlay = document.getElementById("btn-play-soal");
    const statusQuota = document.getElementById("status-audio-soal");

    btnPlay.disabled = sudahDiputar;
    btnPlay.innerText = sudahDiputar ? "✔ Audio Terkunci" : "▶ Putar Audio Soal";
    statusQuota.innerText = sudahDiputar ? "Sisa: 0x" : `Sisa: ${examState.batas_putar}x`;

    btnPlay.onclick = () => {
      if ((examState.audio_terpakai[kunciAudio] || 0) >= examState.batas_putar) return;
      examState.audio_terpakai[kunciAudio] = (examState.audio_terpakai[kunciAudio] || 0) + 1;
      simpanCheckpointUjian();
      btnPlay.disabled = true;
      btnPlay.innerText = "🔊 Memutar...";
      statusQuota.innerText = "Sisa: 0x";

      putarAudioFile(s.audio_url, () => {
        btnPlay.innerText = "✔ Audio Terkunci";
      });
    };
  } else {
    audioWrap.classList.add("hidden");
  }

  renderOpsiUjian(s, indexBaru);

  document.getElementById("btn-prev").disabled = indexBaru === 0;
  const isTerakhir = indexBaru === total - 1;
  document.getElementById("btn-next").classList.toggle("hidden", isTerakhir);
  document.getElementById("btn-selesai").classList.toggle("hidden", !isTerakhir);
}

function renderOpsiUjian(soal, idxSoal) {
  const container = document.getElementById("opsi-container");
  container.innerHTML = "";
  const jawabanAktif = examState.jawaban_siswa[idxSoal];

  if (soal.mode_opsi === "gambar") {
    container.className = "opsi-grid-gambar";
    soal.opsi_gambar_urls.forEach((imgUrl, idxOpsi) => {
      const card = document.createElement("div");
      card.className = `opsi-card-img ${jawabanAktif === idxOpsi ? "selected" : ""}`;
      card.innerHTML = `
        <button type="button" class="btn-zoom-opsi" aria-label="Perbesar">🔍</button>
        <span class="opsi-num">${idxOpsi + 1}</span>
        <img src="${imgUrl}" alt="Opsi ${idxOpsi + 1}">
      `;
      const btnZoom = card.querySelector(".btn-zoom-opsi");
      if (btnZoom) {
        btnZoom.onclick = (e) => {
          e.stopPropagation();
          bukaModalZoom(imgUrl);
        };
      }
      card.onclick = () => pilihJawaban(idxSoal, idxOpsi);
      container.appendChild(card);
    });
  } else if (soal.mode_opsi === "audio_opsi") {
    container.className = "opsi-list";
    soal.opsi_audio_urls.forEach((audUrl, idxOpsi) => {
      const row = document.createElement("div");
      row.className = `opsi-audio-row ${jawabanAktif === idxOpsi ? "selected" : ""}`;

      const btnPilih = document.createElement("button");
      btnPilih.type = "button";
      btnPilih.className = "opsi-audio-pilih";
      btnPilih.innerHTML = `<span class="opsi-num">${idxOpsi + 1}</span>`;
      btnPilih.onclick = () => pilihJawaban(idxSoal, idxOpsi);

      const kunciOpsiAud = `opsi_${soal.id_asli}_${idxOpsi}`;
      const sudahPutar = (examState.audio_terpakai[kunciOpsiAud] || 0) >= examState.batas_putar;

      const btnAud = document.createElement("button");
      btnAud.type = "button";
      btnAud.className = "btn btn-sm btn-accent";
      btnAud.disabled = sudahPutar;
      btnAud.innerText = sudahPutar ? "✔ Terkunci" : "▶ Putar (1x)";
      btnAud.onclick = (e) => {
        e.stopPropagation();
        if ((examState.audio_terpakai[kunciOpsiAud] || 0) >= examState.batas_putar) return;
        examState.audio_terpakai[kunciOpsiAud] = (examState.audio_terpakai[kunciOpsiAud] || 0) + 1;
        simpanCheckpointUjian();
        btnAud.disabled = true;
        btnAud.innerText = "🔊...";

        putarAudioFile(audUrl, () => {
          btnAud.innerText = "✔ Terkunci";
        });
      };

      row.appendChild(btnPilih);
      row.appendChild(btnAud);
      container.appendChild(row);
    });
  } else {
    container.className = "opsi-list";
    soal.opsi_tampil.forEach((teksOpsi, idxOpsi) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `opsi-item ${jawabanAktif === idxOpsi ? "selected" : ""}`;
      btn.innerHTML = `<span class="opsi-num">${idxOpsi + 1}</span><span>${teksOpsi}</span>`;
      btn.onclick = () => pilihJawaban(idxSoal, idxOpsi);
      container.appendChild(btn);
    });
  }
}

function pilihJawaban(idxSoal, idxOpsi) {
  examState.jawaban_siswa[idxSoal] = idxOpsi;
  simpanCheckpointUjian();
  renderOpsiUjian(examState.soal_list[idxSoal], idxSoal);
}

function putarAudioFile(url, onEndedCallback) {
  hentikanAudio();
  currentAudioPlayState = { onEnded: onEndedCallback };
  globalAudio.src = url;
  globalAudio.play().catch(() => {
    if (typeof onEndedCallback === "function") onEndedCallback();
    currentAudioPlayState = null;
  });
}

function hentikanAudio() {
  globalAudio.pause();
  globalAudio.currentTime = 0;
  if (currentAudioPlayState && typeof currentAudioPlayState.onEnded === "function") {
    currentAudioPlayState.onEnded();
  }
  currentAudioPlayState = null;
}

function bukaModalGrid() {
  if (!examState) return;
  const container = document.getElementById("grid-nomor-container");
  container.innerHTML = "";

  examState.soal_list.forEach((s, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "grid-btn";
    if (examState.jawaban_siswa[idx] !== null) btn.classList.add("answered");
    if (idx === examState.indexAktif) btn.classList.add("current");

    btn.innerText = s.no_tampil;
    btn.onclick = () => {
      document.getElementById("modal-grid").classList.add("hidden");
      pindahSoal(idx);
    };
    container.appendChild(btn);
  });

  document.getElementById("modal-grid").classList.remove("hidden");
}

function mulaiTimerUjian() {
  clearInterval(timerInterval);
  updateTampilanTimer();

  timerInterval = setInterval(() => {
    if (!examState || examState.selesai) {
      clearInterval(timerInterval);
      return;
    }
    examState.sisa_detik--;
    if (examState.sisa_detik % 5 === 0) {
      simpanCheckpointUjian();
    }
    updateTampilanTimer();

    if (examState.sisa_detik <= 0) {
      clearInterval(timerInterval);
      selesaikanUjian(true);
    }
  }, 1000);
}

function updateTampilanTimer() {
  if (!examState) return;
  const menit = Math.floor(Math.max(0, examState.sisa_detik) / 60);
  const detik = Math.max(0, examState.sisa_detik) % 60;
  const el = document.getElementById("exam-timer");
  el.innerText = `${String(menit).padStart(2, "0")}:${String(detik).padStart(2, "0")}`;
  el.classList.toggle("urgent", examState.sisa_detik <= 300);
}

/* =========================================================
   MODUL 4: ANTI-CHEAT KELUAR LAYAR (TOLERANSI 3X)
   ========================================================= */
function handlePelanggaranLayar() {
  if (!examState || examState.selesai) return;
  if (document.hidden) {
    examState.pelanggaran_layar++;
    simpanCheckpointUjian();
    const ke = examState.pelanggaran_layar;

    if (ke >= 3) {
      tampilkanModalAlert(
        "Ujian Dihentikan Otomatis",
        "Anda telah meninggalkan layar ujian sebanyak 3 kali. Jawaban Anda dikumpulkan secara otomatis."
      );
      selesaikanUjian(true);
    } else {
      tampilkanModalAlert(
        `Peringatan Pelanggaran (${ke} / 3)`,
        "Dilarang meninggalkan layar ujian atau membuka aplikasi lain! Pada pelanggaran ke-3 ujian akan langsung dihentikan."
      );
    }
  }
}

/* =========================================================
   MODUL 5: PENILAIAN SKALA 100, DETAIL JAWABAN & SINKRONISASI
   ========================================================= */
function konfirmasiSelesaiUjian() {
  if (!examState) return;
  const kosong = examState.jawaban_siswa.filter((j) => j === null).length;
  const pesan = kosong > 0
    ? `Masih ada ${kosong} soal yang belum dijawab. Yakin ingin mengakhiri ujian sekarang?`
    : "Semua soal sudah terjawab. Yakin ingin mengumpulkan jawaban sekarang?";

  tampilkanModalKonfirmasi("Selesaikan Ujian?", pesan, () => selesaikanUjian(false));
}

function susunDetailJawabanString(soalList, jawabanSiswa) {
  const huruf = ["A", "B", "C", "D"];
  return soalList.map((s, idx) => {
    const jwb = jawabanSiswa[idx];
    if (jwb === null || jwb === undefined) {
      return `${s.no_tampil}:-`;
    }
    const simbol = jwb === s.kunci_benar ? "✓" : "✗";
    return `${s.no_tampil}:${huruf[jwb] || (jwb + 1)}${simbol}`;
  }).join(", ");
}

async function selesaikanUjian(otomatis) {
  if (!examState || examState.selesai) return;
  examState.selesai = true;
  hapusCheckpointUjian(examState.kode_set);
  clearInterval(timerInterval);
  hentikanAudio();

  let benarReading = 0;
  let benarListening = 0;

  examState.soal_list.forEach((s, idx) => {
    const jwb = examState.jawaban_siswa[idx];
    if (jwb !== null && jwb === s.kunci_benar) {
      if (s.bagian === "Reading") benarReading++;
      else benarListening++;
    }
  });

  const bobot = examState.bobot_per_soal;
  const skorReading = Math.round(benarReading * bobot * 10) / 10;
  const skorListening = Math.round(benarListening * bobot * 10) / 10;
  const totalSkor = Math.round((skorReading + skorListening) * 10) / 10;
  const totalBenar = benarReading + benarListening;
  const isLulus = totalSkor >= examState.nilai_lulus;
  const detailJawabanStr = susunDetailJawabanString(examState.soal_list, examState.jawaban_siswa);

  tampilkanView("view-hasil");
  document.getElementById("hasil-kode-set").innerText = `${examState.kode_set} • Tipe ${examState.tipe_soal}`;
  document.getElementById("hasil-nama-siswa").innerText = currentUser.nama_lengkap;
  document.getElementById("hasil-total-skor").innerText = totalSkor;
  document.getElementById("hasil-jumlah-benar").innerText = `Benar: ${totalBenar} / ${examState.soal_list.length} Soal`;
  document.getElementById("hasil-skor-reading").innerText = skorReading;
  document.getElementById("hasil-skor-listening").innerText = skorListening;

  const badgeStatus = document.getElementById("hasil-status-badge");
  badgeStatus.innerText = isLulus ? `LULUS (≥ ${examState.nilai_lulus})` : `BELUM LULUS (< ${examState.nilai_lulus})`;
  badgeStatus.className = `status-pill ${isLulus ? "status-lulus" : "status-gagal"}`;

  reviewState = {
    kode_set: examState.kode_set,
    soal_list: examState.soal_list,
    jawaban_siswa: examState.jawaban_siswa,
    data_pembahasan: null,
    mode_pembahasan: false,
    indexAktif: 0
  };

  if (window.IS_LPK_MODE) {
    const btnPembahasan = document.getElementById("btn-buka-pembahasan");
    if (btnPembahasan) btnPembahasan.remove();
  } else {
    cekKetersediaanPembahasan(examState.kode_set);
  }

  const payloadNilai = {
    action: "submit_nilai",
    username: currentUser.username,
    nama_lengkap: currentUser.nama_lengkap,
    kelas: currentUser.kelas || "",
    kode_set: examState.kode_set,
    tipe_soal: examState.tipe_soal,
    skor_reading: skorReading,
    skor_listening: skorListening,
    total_skor: totalSkor,
    status_lulus: isLulus ? "LULUS" : "TIDAK LULUS",
    jumlah_pelanggaran: examState.pelanggaran_layar || 0,
    detail_jawaban: detailJawabanStr
  };

  const syncInfo = document.getElementById("hasil-sync-info");
  syncInfo.innerText = "Menyimpan hasil ke server...";
  const terkirim = await kirimSkorKeServer(payloadNilai);

  if (terkirim) {
    syncInfo.innerText = "✔ Nilai berhasil tercatat di server.";
  } else {
    UBTStorage.tambahAntreanNilai(payloadNilai);
    syncInfo.innerText = "⚠ Offline: Nilai disimpan di HP dan akan dikirim saat online.";
  }
}

async function kirimSkorKeServer(payload) {
  try {
    const params = new URLSearchParams(payload).toString();
    const res = await fetch(`${getApiUrl()}?${params}`);
    const data = await res.json();
    return data.status === "success" || data.status === "ok";
  } catch (e) {
    return false;
  }
}

/* =========================================================
   MODUL 6: REVIEW JAWABAN & PEMBAHASAN TERPISAH
   ========================================================= */
async function cekKetersediaanPembahasan(kodeSet) {
  if (window.IS_LPK_MODE) return;
  const btnPembahasan = document.getElementById("btn-buka-pembahasan");
  if (!btnPembahasan) return;
  btnPembahasan.disabled = true;
  btnPembahasan.innerText = "📖 Memeriksa pembahasan...";

  try {
    const res = await fetch(`pembahasan/${kodeSet}.json?t=${Date.now()}`);
    if (!res.ok) throw new Error("Tidak ada");
    const jsonPembahasan = await res.json();

    if (jsonPembahasan && jsonPembahasan.pembahasan) {
      reviewState.data_pembahasan = jsonPembahasan.pembahasan;
      btnPembahasan.disabled = false;
      btnPembahasan.innerText = "📖 Pembahasan Soal";
    } else {
      throw new Error("Kosong");
    }
  } catch (e) {
    btnPembahasan.disabled = true;
    btnPembahasan.innerText = "📖 Pembahasan Soal (Belum Tersedia)";
  }
}

function mulaiModeReview(denganPembahasan) {
  if (!reviewState) return;
  if (denganPembahasan && window.IS_LPK_MODE) return;
  reviewState.mode_pembahasan = denganPembahasan;
  document.getElementById("rev-judul-mode").innerText = denganPembahasan ? "PEMBAHASAN SOAL" : "REVIEW JAWABAN";
  tampilkanView("view-review");
  renderSoalReview(0);
}

function renderSoalReview(idx) {
  if (!reviewState || idx < 0 || idx >= reviewState.soal_list.length) return;
  hentikanAudio();
  reviewState.indexAktif = idx;

  const s = reviewState.soal_list[idx];
  const jwbSiswa = reviewState.jawaban_siswa[idx];
  const isBenar = jwbSiswa !== null && jwbSiswa === s.kunci_benar;

  document.getElementById("rev-nomor").innerText = `${s.no_tampil} / ${reviewState.soal_list.length}`;

  const banner = document.getElementById("rev-status-banner");
  if (jwbSiswa === null) {
    banner.className = "alert alert-warning";
    banner.innerText = "Tidak Dijawab (Kosong)";
  } else if (isBenar) {
    banner.className = "alert alert-success";
    banner.innerText = `✔ Jawaban Anda Benar (Pilihan ${jwbSiswa + 1})`;
  } else {
    banner.className = "alert alert-danger";
    banner.innerText = `✖ Jawaban Anda Salah (Pilihan ${jwbSiswa + 1})`;
  }

  document.getElementById("rev-instruksi").innerHTML = s.instruksi || "";
  const teksEl = document.getElementById("rev-teks");
  if (s.teks_soal) {
    teksEl.innerHTML = s.teks_soal;
    teksEl.classList.remove("hidden");
  } else {
    teksEl.classList.add("hidden");
  }

  const imgWrap = document.getElementById("rev-gambar-wrap");
  if (s.gambar_url) {
    document.getElementById("rev-gambar").src = s.gambar_url;
    imgWrap.classList.remove("hidden");
  } else {
    imgWrap.classList.add("hidden");
  }

  const audWrap = document.getElementById("rev-audio-wrap");
  if (s.audio_url) {
    audWrap.classList.remove("hidden");
    document.getElementById("btn-rev-play-soal").onclick = () => putarAudioFile(s.audio_url, null);
  } else {
    audWrap.classList.add("hidden");
  }

  const opsiContainer = document.getElementById("rev-opsi-container");
  opsiContainer.innerHTML = "";
  const tampilKunci = reviewState.mode_pembahasan && !window.IS_LPK_MODE;

  if (s.mode_opsi === "gambar") {
    opsiContainer.className = "opsi-grid-gambar";
    s.opsi_gambar_urls.forEach((imgUrl, i) => {
      const card = document.createElement("div");
      card.className = "opsi-card-img";
      if (i === jwbSiswa) card.classList.add(isBenar ? "opsi-correct" : "opsi-wrong");
      if (tampilKunci && i === s.kunci_benar) card.classList.add("opsi-correct");

      card.innerHTML = `
        <button type="button" class="btn-zoom-opsi" aria-label="Perbesar">🔍</button>
        <span class="opsi-num">${i + 1}</span>
        <img src="${imgUrl}" alt="Opsi ${i + 1}">
      `;

      const btnZoom = card.querySelector(".btn-zoom-opsi");
      if (btnZoom) {
        btnZoom.onclick = (e) => {
          e.stopPropagation();
          bukaModalZoom(imgUrl);
        };
      }

      opsiContainer.appendChild(card);
    });
  } else if (s.mode_opsi === "audio_opsi") {
    opsiContainer.className = "opsi-list";
    s.opsi_audio_urls.forEach((audUrl, i) => {
      const row = document.createElement("div");
      row.className = "opsi-audio-row";
      if (i === jwbSiswa) row.classList.add(isBenar ? "opsi-correct" : "opsi-wrong");
      if (tampilKunci && i === s.kunci_benar) row.classList.add("opsi-correct");

      row.innerHTML = `
        <div class="opsi-audio-pilih">
          <span class="opsi-num">${i + 1}</span>
        </div>
      `;
      const btnAud = document.createElement("button");
      btnAud.type = "button";
      btnAud.className = "btn btn-sm btn-accent";
      btnAud.innerText = "▶ Putar";
      btnAud.onclick = () => putarAudioFile(audUrl, null);
      row.appendChild(btnAud);
      opsiContainer.appendChild(row);
    });
  } else {
    opsiContainer.className = "opsi-list";
    s.opsi_tampil.forEach((teksOpsi, i) => {
      const div = document.createElement("div");
      div.className = "opsi-item";
      if (i === jwbSiswa) div.classList.add(isBenar ? "opsi-correct" : "opsi-wrong");
      if (tampilKunci && i === s.kunci_benar) div.classList.add("opsi-correct");

      div.innerHTML = `<span class="opsi-num">${i + 1}</span><span>${teksOpsi}</span>`;
      opsiContainer.appendChild(div);
    });
  }

  const boxPembahasan = document.getElementById("rev-pembahasan-box");
  if (reviewState.mode_pembahasan && !window.IS_LPK_MODE && reviewState.data_pembahasan) {
    boxPembahasan.classList.remove("hidden");
    const info = reviewState.data_pembahasan[String(s.id_asli)];

    if (info) {
      const transWrap = document.getElementById("rev-transkrip-wrap");
      if (info.transkrip_audio) {
        document.getElementById("rev-transkrip").innerText = info.transkrip_audio;
        transWrap.classList.remove("hidden");
      } else {
        transWrap.classList.add("hidden");
      }

      document.getElementById("rev-terjemahan").innerText = info.terjemahan || "-";
      document.getElementById("rev-penjelasan").innerText = info.penjelasan || "-";

      const kosaWrap = document.getElementById("rev-kosakata-wrap");
      const kosaList = document.getElementById("rev-kosakata");
      kosaList.innerHTML = "";
      if (Array.isArray(info.kosakata) && info.kosakata.length > 0) {
        info.kosakata.forEach((k) => {
          const li = document.createElement("li");
          li.innerText = k;
          kosaList.appendChild(li);
        });
        kosaWrap.classList.remove("hidden");
      } else {
        kosaWrap.classList.add("hidden");
      }
    } else {
      document.getElementById("rev-transkrip-wrap").classList.add("hidden");
      document.getElementById("rev-terjemahan").innerText = "-";
      document.getElementById("rev-penjelasan").innerText = "Pembahasan untuk nomor ini belum ditambahkan.";
      document.getElementById("rev-kosakata-wrap").classList.add("hidden");
    }
  } else {
    boxPembahasan.classList.add("hidden");
  }

  document.getElementById("btn-rev-prev").disabled = idx === 0;
  document.getElementById("btn-rev-next").disabled = idx === reviewState.soal_list.length - 1;
}

/* =========================================================
   MODUL 7: LAPORAN GURU & ADMIN, DETAIL JAWABAN & CETAK
   ========================================================= */
function bukaHalamanLaporan() {
  if (!isGuruOrAdmin()) return;
  const infoRole = document.getElementById("lap-info-role");
  if (infoRole) {
    infoRole.innerText = `${currentUser.role} • ${currentUser.nama_lengkap}`;
  }
  tampilkanView("view-laporan");
  muatDataLaporan();
}

async function muatDataLaporan() {
  const errBox = document.getElementById("lap-error");
  const container = document.getElementById("lap-list-container");
  const selKelas = document.getElementById("filter-lap-kelas");
  const selPaket = document.getElementById("filter-lap-paket");

  errBox.classList.add("hidden");
  container.innerHTML = `<div class="loading-box">Memuat data rekap nilai dari server...</div>`;

  const reqKelas = selKelas ? selKelas.value : "ALL";
  const reqSet = selPaket ? selPaket.value : "ALL";

  try {
    const url = `${getApiUrl()}?action=get_laporan&username=${encodeURIComponent(currentUser.username)}&kelas=${encodeURIComponent(reqKelas)}&kode_set=${encodeURIComponent(reqSet)}`;
    const res = await fetch(url);
    const data = await res.json();

    if (data.status !== "success") {
      throw new Error(data.message || "Gagal mengambil data laporan.");
    }

    // Perbarui opsi dropdown filter tanpa menghilangkan pilihan aktif
    if (selKelas && Array.isArray(data.daftar_kelas)) {
      const prevK = selKelas.value;
      selKelas.innerHTML = `<option value="ALL">Semua Kelas</option>`;
      data.daftar_kelas.forEach((k) => {
        const opt = document.createElement("option");
        opt.value = k;
        opt.innerText = k;
        selKelas.appendChild(opt);
      });
      if (data.daftar_kelas.includes(prevK) || prevK === "ALL") selKelas.value = prevK;
    }

    if (selPaket && Array.isArray(data.daftar_paket)) {
      const prevP = selPaket.value;
      selPaket.innerHTML = `<option value="ALL">Semua Paket</option>`;
      data.daftar_paket.forEach((p) => {
        const opt = document.createElement("option");
        opt.value = p;
        opt.innerText = p;
        selPaket.appendChild(opt);
      });
      if (data.daftar_paket.includes(prevP) || prevP === "ALL") selPaket.value = prevP;
    }

    const rows = Array.isArray(data.laporan) ? data.laporan : [];
    laporanDataCache = rows;

    // Hitung statistik ringkas
    const totalUjian = rows.length;
    const sumSkor = rows.reduce((acc, r) => acc + (Number(r.total_skor) || 0), 0);
    const rata = totalUjian > 0 ? (Math.round((sumSkor / totalUjian) * 10) / 10) : 0;
    const lulus = rows.filter((r) => (Number(r.total_skor) || 0) >= 80).length;

    document.getElementById("lap-stat-total").innerText = totalUjian;
    document.getElementById("lap-stat-rata").innerText = rata;
    document.getElementById("lap-stat-lulus").innerText = lulus;

    if (rows.length === 0) {
      container.innerHTML = `<div class="card text-center">Belum ada data nilai untuk filter ini.</div>`;
      return;
    }

    const tableHtml = rows.map((r, idx) => {
      const isLulus = (Number(r.total_skor) || 0) >= 80;
      const adaDetail = r.detail_jawaban && r.detail_jawaban.toString().trim() !== "";
      return `
        <tr>
          <td>
            <strong>${escapeHtml(r.nama_lengkap)}</strong><br>
            <span class="sub-text" style="font-size:11px;">${escapeHtml(r.username)} • ${escapeHtml(r.kelas)}</span>
          </td>
          <td>${escapeHtml(r.kode_set)}</td>
          <td class="text-center"><span class="badge badge-read">T${r.tipe_soal}</span></td>
          <td class="text-center">${r.skor_reading} / ${r.skor_listening}</td>
          <td class="text-center">
            <strong>${r.total_skor}</strong><br>
            <span class="badge ${isLulus ? "badge-lulus-sm" : "badge-gagal-sm"}">${isLulus ? "LULUS" : "BELUM"}</span>
          </td>
          <td class="text-center">
            <button type="button" class="btn btn-sm ${adaDetail ? "btn-outline" : "btn-light-border"}" onclick="bukaModalDetailJawaban(${idx})" ${adaDetail ? "" : "disabled"}>
              ${adaDetail ? "Detail" : "-"}
            </button>
          </td>
        </tr>
      `;
    }).join("");

    container.innerHTML = `
      <div class="card" style="padding:0; overflow:hidden;">
        <div class="table-responsive">
          <table class="laporan-table">
            <thead>
              <tr>
                <th>Peserta / Kelas</th>
                <th>Paket</th>
                <th class="text-center">Tipe</th>
                <th class="text-center">R / L</th>
                <th class="text-center">Total</th>
                <th class="text-center">Jawaban</th>
              </tr>
            </thead>
            <tbody>${tableHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  } catch (err) {
    errBox.innerText = err.message;
    errBox.classList.remove("hidden");
    container.innerHTML = "";
  }
}

function bukaModalDetailJawaban(idx) {
  const row = laporanDataCache[idx];
  if (!row) return;

  document.getElementById("detail-jwb-title").innerText = `${row.nama_lengkap} (${row.kode_set})`;
  document.getElementById("detail-jwb-meta").innerText =
    `ID: ${row.username} • Kelas: ${row.kelas} • Tipe Soal: ${row.tipe_soal} • Skor: ${row.total_skor} (${row.waktu_selesai})`;

  const grid = document.getElementById("detail-jwb-grid");
  grid.innerHTML = "";

  const detailStr = (row.detail_jawaban || "").toString().trim();
  if (!detailStr) {
    grid.innerHTML = `<div class="sub-text" style="grid-column:1/-1;">Detail jawaban per nomor belum tersedia untuk sesi ujian ini.</div>`;
  } else {
    const items = detailStr.split(",").map((x) => x.trim()).filter(Boolean);
    items.forEach((it) => {
      const cell = document.createElement("div");
      cell.className = "dj-cell";
      if (it.includes("✓")) cell.classList.add("dj-ok");
      else if (it.includes("✗")) cell.classList.add("dj-bad");
      else cell.classList.add("dj-empty");
      cell.innerText = it;
      grid.appendChild(cell);
    });
  }

  document.getElementById("modal-detail-jawaban").classList.remove("hidden");
}

function bangunHtmlLaporanCetak() {
  const filterK = document.getElementById("filter-lap-kelas").value;
  const filterP = document.getElementById("filter-lap-paket").value;
  const sertakanDetail = document.getElementById("chk-sertakan-detail").checked;
  const roleTitle = (currentUser.role || "").toUpperCase() === "ADMIN_LPK"
    ? "LAPORAN REKAP NILAI ADMIN LPK"
    : "LAPORAN REKAP NILAI KELAS (GURU)";
  const tglCetak = new Date().toLocaleString("id-ID");

  const rowsHtml = laporanDataCache.map((r, i) => {
    const status = (Number(r.total_skor) || 0) >= 80 ? "LULUS" : "BELUM LULUS";
    let html = `
      <tr>
        <td style="text-align:center;">${i + 1}</td>
        <td>${escapeHtml(r.waktu_selesai)}</td>
        <td><strong>${escapeHtml(r.nama_lengkap)}</strong><br><small>${escapeHtml(r.username)}</small></td>
        <td>${escapeHtml(r.kelas)}</td>
        <td>${escapeHtml(r.kode_set)}</td>
        <td style="text-align:center;">Tipe ${r.tipe_soal}</td>
        <td style="text-align:center;">${r.skor_reading}</td>
        <td style="text-align:center;">${r.skor_listening}</td>
        <td style="text-align:center;"><strong>${r.total_skor}</strong></td>
        <td style="text-align:center;">${status}</td>
      </tr>
    `;
    if (sertakanDetail && r.detail_jawaban) {
      html += `
        <tr class="print-detail-row">
          <td colspan="10"><strong>Detail Jawaban (Tipe ${r.tipe_soal}):</strong> ${escapeHtml(r.detail_jawaban)}</td>
        </tr>
      `;
    }
    return html;
  }).join("");

  return `
    <div class="print-header">
      <h1>${roleTitle}</h1>
      <div class="print-meta">
        Pencetak: <strong>${escapeHtml(currentUser.nama_lengkap)}</strong> (${escapeHtml(currentUser.role)}) |
        Filter Kelas: <strong>${escapeHtml(filterK)}</strong> |
        Filter Paket: <strong>${escapeHtml(filterP)}</strong> |
        Dicetak: ${tglCetak}
      </div>
    </div>
    <table class="print-table">
      <thead>
        <tr>
          <th style="width:28px; text-align:center;">No</th>
          <th>Waktu</th>
          <th>Peserta</th>
          <th>Kelas</th>
          <th>Paket</th>
          <th style="text-align:center;">Tipe</th>
          <th style="text-align:center;">Read</th>
          <th style="text-align:center;">List</th>
          <th style="text-align:center;">Total</th>
          <th style="text-align:center;">Status</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function cetakLaporanPDF() {
  if (!laporanDataCache.length) {
    tampilkanModalAlert("Info", "Tidak ada data laporan untuk dicetak.");
    return;
  }
  const printArea = document.getElementById("print-area");
  printArea.innerHTML = bangunHtmlLaporanCetak();
  window.print();
}

function eksporLaporanDOCX() {
  if (!laporanDataCache.length) {
    tampilkanModalAlert("Info", "Tidak ada data laporan untuk diunduh.");
    return;
  }
  const htmlIsi = bangunHtmlLaporanCetak();
  const docHtml = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
          xmlns:w="urn:schemas-microsoft-com:office:word"
          xmlns="http://www.w3.org/TR/REC-html40">
    <head>
      <meta charset="utf-8">
      <title>Laporan Nilai UBT</title>
      <style>
        body { font-family: Arial, sans-serif; font-size: 11pt; }
        .print-header h1 { color: #1E3A8A; margin: 0 0 4px; font-size: 16pt; }
        .print-meta { font-size: 9.5pt; color: #334155; margin-bottom: 10px; }
        table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
        th, td { border: 1px solid #64748B; padding: 4px 6px; vertical-align: top; }
        th { background-color: #1E3A8A; color: #FFFFFF; }
        .print-detail-row td { background-color: #F1F5F9; font-size: 8.5pt; }
      </style>
    </head>
    <body>${htmlIsi}</body>
    </html>
  `;
  const filterK = document.getElementById("filter-lap-kelas").value;
  const namaFile = `Laporan_UBT_${filterK}_${new Date().toISOString().slice(0, 10)}.doc`;
  unduhBlobFile(docHtml, namaFile, "application/msword");
}

/* =========================================================
   MODUL 8: CETAK SOAL TIPE 1 (STANDAR) KE PDF / DOCX
   ========================================================= */
function blobKeDataUrl(blob) {
  return new Promise((resolve) => {
    if (!blob) return resolve("");
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result || "");
    reader.onerror = () => resolve("");
    reader.readAsDataURL(blob);
  });
}

async function cetakSoalTipe1(kodeSet, format) {
  const paket = await UBTStorage.ambilPaket(kodeSet);
  if (!paket || !paket.soal_json) {
    tampilkanModalAlert("Info", `Paket ${kodeSet} belum tersedia di penyimpanan lokal.`);
    return;
  }

  const soalJson = paket.soal_json;
  const mediaBlobs = paket.media_blobs || {};
  const mapSoal = {};
  (soalJson.daftar_soal || []).forEach((s) => { mapSoal[s.id_asli] = s; });

  const urutanTipe1 = (soalJson.peta_tipe && soalJson.peta_tipe["1"]) ||
    (soalJson.daftar_soal || []).map((s) => s.id_asli);

  const simbolAngka = ["①", "②", "③", "④"];
  let itemsHtml = "";

  for (let i = 0; i < urutanTipe1.length; i++) {
    const s = mapSoal[urutanTipe1[i]];
    if (!s) continue;

    let imgStimulusHtml = "";
    if (s.gambar_soal && mediaBlobs[s.gambar_soal]) {
      const dataUrl = await blobKeDataUrl(mediaBlobs[s.gambar_soal]);
      if (dataUrl) imgStimulusHtml = `<img class="print-soal-img" src="${dataUrl}" alt="Gambar ${i + 1}">`;
    }

    const audioInfoHtml = s.audio_soal
      ? `<div style="font-size:10.5px; color:#5B21B6; margin:4px 0;"><strong>[Audio Listening: ${escapeHtml(s.audio_soal)}]</strong></div>`
      : "";

    let opsiHtml = "";
    if (s.mode_opsi === "gambar") {
      const cells = [];
      for (let o = 0; o < 4; o++) {
        const pathImg = s.opsi[o];
        const dataUrl = (pathImg && mediaBlobs[pathImg]) ? await blobKeDataUrl(mediaBlobs[pathImg]) : "";
        cells.push(`<div><strong>${simbolAngka[o]}</strong>${dataUrl ? `<img src="${dataUrl}" alt="Opsi ${o + 1}">` : ""}</div>`);
      }
      opsiHtml = `<div class="print-opsi-grid">${cells.join("")}</div>`;
    } else if (s.mode_opsi === "audio_opsi") {
      opsiHtml = `<div class="print-opsi-list">${s.opsi.map((p, o) => `<div>${simbolAngka[o]} [Audio: ${escapeHtml(p)}]</div>`).join("")}</div>`;
    } else {
      opsiHtml = `<div class="print-opsi-list">${s.opsi.map((t, o) => `<div>${simbolAngka[o]} ${t}</div>`).join("")}</div>`;
    }

    itemsHtml += `
      <div class="print-soal-item">
        <div class="print-soal-head">${i + 1}. [${s.bagian}] ${s.instruksi || ""}</div>
        ${s.teks_soal ? `<div class="print-soal-teks">${s.teks_soal}</div>` : ""}
        ${imgStimulusHtml}
        ${audioInfoHtml}
        ${opsiHtml}
      </div>
    `;
  }

  const headerHtml = `
    <div class="print-header">
      <h1>NASKAH SOAL UBT EPS-TOPIK — ${escapeHtml(kodeSet)} (TIPE 1 STANDAR)</h1>
      <div class="print-meta">
        Jumlah Soal: ${urutanTipe1.length} Nomor | Dicetak oleh: ${escapeHtml(currentUser.nama_lengkap)} (${escapeHtml(currentUser.role)})
      </div>
    </div>
    ${itemsHtml}
  `;

  if (format === "pdf") {
    const printArea = document.getElementById("print-area");
    printArea.innerHTML = headerHtml;
    window.print();
  } else {
    const docHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office"
            xmlns:w="urn:schemas-microsoft-com:office:word"
            xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <title>Soal ${kodeSet} Tipe 1</title>
        <style>
          body { font-family: 'Malgun Gothic', Arial, sans-serif; font-size: 11pt; }
          .print-header h1 { color: #1E3A8A; font-size: 15pt; margin: 0 0 4px; }
          .print-meta { font-size: 9pt; color: #334155; margin-bottom: 12px; border-bottom: 2px solid #1E3A8A; padding-bottom: 6px; }
          .print-soal-item { margin-bottom: 14px; }
          .print-soal-head { font-weight: bold; margin-bottom: 4px; }
          .print-soal-teks { background: #F8FAFC; border: 1px solid #CBD5E1; padding: 6px 8px; margin: 4px 0; white-space: pre-line; }
          .print-soal-img { max-width: 280px; margin: 6px 0; }
          .print-opsi-list { margin-left: 12px; }
          .print-opsi-grid img { max-width: 140px; }
        </style>
      </head>
      <body>${headerHtml}</body>
      </html>
    `;
    unduhBlobFile(docHtml, `Soal_${kodeSet}_Tipe1.doc`, "application/msword");
  }
}

function unduhBlobFile(content, filename, mimeType) {
  const blob = new Blob(["\ufeff", content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* =========================================================
   UTILITAS MODAL DIALOG & ZOOM GAMBAR
   ========================================================= */
function tampilkanModalAlert(judul, pesan) {
  document.getElementById("modal-alert-title").innerText = judul;
  document.getElementById("modal-alert-msg").innerText = pesan;
  const actions = document.getElementById("modal-alert-actions");
  actions.innerHTML = `<button type="button" id="btn-modal-ok" class="btn btn-primary btn-block">Mengerti</button>`;
  document.getElementById("btn-modal-ok").onclick = () => {
    document.getElementById("modal-alert").classList.add("hidden");
  };
  document.getElementById("modal-alert").classList.remove("hidden");
}

function tampilkanModalKonfirmasi(judul, pesan, onYa) {
  document.getElementById("modal-alert-title").innerText = judul;
  document.getElementById("modal-alert-msg").innerText = pesan;
  const actions = document.getElementById("modal-alert-actions");
  actions.innerHTML = `
    <button type="button" id="btn-modal-batal" class="btn btn-light-border" style="flex:1;">Batal</button>
    <button type="button" id="btn-modal-ya" class="btn btn-primary" style="flex:1;">Ya, Lanjutkan</button>
  `;
  document.getElementById("btn-modal-batal").onclick = () => {
    document.getElementById("modal-alert").classList.add("hidden");
  };
  document.getElementById("btn-modal-ya").onclick = () => {
    document.getElementById("modal-alert").classList.add("hidden");
    if (typeof onYa === "function") onYa();
  };
  document.getElementById("modal-alert").classList.remove("hidden");
}

function bukaModalZoom(srcUrl) {
  const imgTarget = document.getElementById("zoom-img-target");
  const btnToggle = document.getElementById("btn-zoom-toggle");
  const scrollArea = document.getElementById("zoom-scroll-area");
  const modalZoom = document.getElementById("modal-zoom");
  if (!imgTarget || !modalZoom) return;

  imgTarget.src = srcUrl;
  imgTarget.classList.remove("zoomed");
  if (btnToggle) btnToggle.innerText = "🔍 Perbesar 2x";
  if (scrollArea) {
    scrollArea.scrollTop = 0;
    scrollArea.scrollLeft = 0;
    scrollArea.style.alignItems = "center";
    scrollArea.style.justifyContent = "center";
  }

  modalZoom.classList.remove("hidden");
}

function togglePerbesaranZoom() {
  const imgTarget = document.getElementById("zoom-img-target");
  const btnToggle = document.getElementById("btn-zoom-toggle");
  const scrollArea = document.getElementById("zoom-scroll-area");
  if (!imgTarget) return;

  const aktifZoom = imgTarget.classList.toggle("zoomed");
  if (btnToggle) btnToggle.innerText = aktifZoom ? "🔍 Ukuran Normal" : "🔍 Perbesar 2x";

  if (scrollArea) {
    if (aktifZoom) {
      scrollArea.style.alignItems = "flex-start";
      scrollArea.style.justifyContent = "flex-start";
    } else {
      scrollArea.style.alignItems = "center";
      scrollArea.style.justifyContent = "center";
    }
  }
}