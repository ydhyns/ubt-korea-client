/* =========================================================
   KONFIGURASI UTAMA SERVER API (GOOGLE APPS SCRIPT)
   ========================================================= */
const API_URL_YSKR = "https://script.google.com/macros/s/AKfycbzhfyoIovAHT967k99FEZBasatKeBQwQtRT4jDOvwXj0TdHCIonGj5iJSvXDOO9ULWqjw/exec";
const API_URL_LPK  = "https://script.google.com/macros/s/AKfycbzuyf0XcOgvasY587VmUH720kGkKakQ7-UuHechArfv40c3Eiavwal8GtB-whq2ZfEQ/exec";

/* =========================================================
   KONFIGURASI PENGACAKAN AMAN & ANTI-DUPLIKASI
   ========================================================= */
const KONFIG_ACAK = {
  // "auto_aman" = acak blok soal secara unik per siswa (Reading & Listening tetap terpisah, soal berpasangan tetap menyatu)
  // "peta_tipe" = gunakan hanya 4 urutan baku dari peta_tipe di soal.json
  mode: "auto_aman",
  acak_opsi_teks: true,            // Acak opsi teks jika aman (tidak memuat rujukan nomor/posisi bawaan)
  acak_opsi_gambar: true,          // Ubah ke false jika gambar opsi sudah tercetak angka ①②③④ di dalam gambar
  acak_opsi_audio: false,          // Default false (paling aman) agar suara "1번/2번/3번/4번" di rekaman MP3 tidak tertukar
  hormati_tipe_manual_admin: true  // Jika admin mengisi Tipe_Soal (1-4) secara manual di Sheet Peserta, ikuti urutan peta_tipe tsb
};

/* =========================================================
   KONFIGURASI DETEKSI PELANGGARAN, SANKSI & NOTIFIKASI GURU
   ========================================================= */
const KONFIG_PELANGGARAN = {
  batas_maksimal: 3,               // Pelanggaran ke-3 langsung menghentikan ujian otomatis
  debounce_ms: 2000,               // Cegah 1 aksi (blur + visibilitychange) terhitung ganda dalam 2 detik
  deteksi_blur: true,              // Deteksi tarik panel notifikasi / split-screen / pop-up
  jeda_cek_blur_ms: 350,           // Tunggu sejenak agar sentuhan sesaat / transisi ke hidden tidak salah hitung
  interval_poll_notif_ms: 15000,   // Cek notifikasi pelanggaran di akun Guru/Admin tiap 15 detik
  suara_notif_guru: true           // Bunyi beep halus via Web Audio API saat notifikasi baru masuk
};

const SUBMIT_TIMEOUT_MS = 25000;
const MAX_URL_GET_FALLBACK = 1900;

function getApiUrl() {
  if (window.IS_LPK_MODE) {
    try {
      const customApi = (localStorage.getItem("ubt_custom_api") || "").trim();
      if (/^https:\/\/script\.google\.com\//i.test(customApi)) {
        return customApi;
      }
    } catch (e) {}
    return API_URL_LPK;
  }
  return API_URL_YSKR;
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

// Pengaman anti-duplikasi pengiriman (mutex memori)
let isSubmittingUjian = false;
let isSyncingAntrean = false;
let isSyncingPelanggaran = false;
const inFlightSubmissionIds = new Set();

// State deteksi pelanggaran & notifikasi real-time guru
let blurCheckTimer = null;
let lastViolationAtMs = 0;
let notifPollTimer = null;
let isPollingNotif = false;
let notifPelanggaranCache = [];
let notifFirstLoadDone = false;

const globalAudio = document.getElementById("global-audio");

/* =========================================================
   INISIALISASI SAAT HALAMAN DIMUAT
   ========================================================= */
document.addEventListener("DOMContentLoaded", () => {
  if (window.UBT_ACCESS_BLOCKED) return;
  terapkanAturanModeLpk();
  pasangEventListener();
  cekSesiTersimpan();
});

function getUserRole() {
  if (!currentUser || !currentUser.role) return "";
  return currentUser.role.toString().trim().toUpperCase();
}

function isGuruOnly() {
  return getUserRole() === "GURU";
}

function isAdminOnly() {
  const r = getUserRole();
  return r === "ADMIN_LPK" || r === "ADMIN";
}

function isGuruOrAdmin() {
  return isGuruOnly() || isAdminOnly();
}

function getModeKey() {
  return window.IS_LPK_MODE ? "lpk" : "yskr";
}

function getSessionStorageKey() {
  return window.IS_LPK_MODE ? "lpk_ubt_user" : "yskr_ubt_user";
}

function getCheckpointKey(kodeSet) {
  if (!currentUser || !currentUser.username || !kodeSet) return null;
  return `ubt_resume_${getModeKey()}_${currentUser.username.toLowerCase()}_${kodeSet.toUpperCase()}`;
}

function getSubmitLogKey() {
  const mode = getModeKey();
  const uname = currentUser && currentUser.username ? currentUser.username.toLowerCase() : "anon";
  return `ubt_submit_log_${mode}_${uname}`;
}

function ambilLogTerkirimLokal() {
  try {
    const raw = localStorage.getItem(getSubmitLogKey());
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === "object") ? parsed : {};
  } catch (e) {
    return {};
  }
}

function tandaiSudahTerkirimLokal(submissionId, kodeSet, status) {
  if (!submissionId) return;
  try {
    const log = ambilLogTerkirimLokal();
    log[submissionId] = {
      kode_set: (kodeSet || "").toUpperCase(),
      status: status || "sent",
      updated_at: Date.now()
    };
    // Batasi ukuran log agar localStorage tetap ringan (simpan 100 entri terbaru)
    const keys = Object.keys(log);
    if (keys.length > 100) {
      keys
        .sort((a, b) => (log[a].updated_at || 0) - (log[b].updated_at || 0))
        .slice(0, keys.length - 100)
        .forEach((k) => delete log[k]);
    }
    localStorage.setItem(getSubmitLogKey(), JSON.stringify(log));
  } catch (e) {}
}

function sudahTercatatTerkirimLokal(submissionId) {
  if (!submissionId) return false;
  const log = ambilLogTerkirimLokal();
  const entry = log[submissionId];
  return Boolean(entry && (entry.status === "sent" || entry.status === "rejected_duplicate"));
}

function getAntreanPelanggaranKey() {
  const mode = getModeKey();
  const uname = currentUser && currentUser.username ? currentUser.username.toLowerCase() : "anon";
  return `ubt_antrean_pel_${mode}_${uname}`;
}

function ambilAntreanPelanggaran() {
  try {
    const raw = localStorage.getItem(getAntreanPelanggaranKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function simpanAntreanPelanggaran(daftar) {
  try {
    const arr = Array.isArray(daftar) ? daftar.slice(-60) : [];
    localStorage.setItem(getAntreanPelanggaranKey(), JSON.stringify(arr));
  } catch (e) {}
}

function upsertAntreanPelanggaran(ev) {
  if (!ev || !ev.event_id) return;
  const arr = ambilAntreanPelanggaran();
  const target = String(ev.event_id).toUpperCase();
  const idx = arr.findIndex((x) => String(x.event_id || "").toUpperCase() === target);
  if (idx >= 0) arr[idx] = ev;
  else arr.push(ev);
  simpanAntreanPelanggaran(arr);
}

function hapusDariAntreanPelanggaran(eventId) {
  if (!eventId) return;
  const target = String(eventId).toUpperCase();
  const sisa = ambilAntreanPelanggaran().filter((x) => String(x.event_id || "").toUpperCase() !== target);
  simpanAntreanPelanggaran(sisa);
}

function getNotifStorageKey(jenis) {
  const mode = getModeKey();
  const uname = currentUser && currentUser.username ? currentUser.username.toLowerCase() : "anon";
  return `ubt_notif_${jenis}_${mode}_${uname}`;
}

function ambilSetNotifLokal(jenis) {
  try {
    const raw = localStorage.getItem(getNotifStorageKey(jenis));
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map((x) => String(x)) : []);
  } catch (e) {
    return new Set();
  }
}

function simpanSetNotifLokal(jenis, idSet) {
  try {
    const arr = Array.from(idSet).slice(-300);
    localStorage.setItem(getNotifStorageKey(jenis), JSON.stringify(arr));
  } catch (e) {}
}

function formatWibSekarang(dateObj) {
  const d = dateObj || new Date();
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).formatToParts(d);
    const map = {};
    parts.forEach((p) => { map[p.type] = p.value; });
    const hh = map.hour === "24" ? "00" : map.hour;
    return `${map.year}-${map.month}-${map.day} ${hh}:${map.minute}:${map.second}`;
  } catch (e) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
}

function formatSisaWaktu(sisaDetik) {
  const s = Math.max(0, Number(sisaDetik) || 0);
  const m = Math.floor(s / 60);
  const d = s % 60;
  return `${String(m).padStart(2, "0")}:${String(d).padStart(2, "0")}`;
}

function hitungLabelSanksi(jmlPelanggaran, alasanSelesai) {
  const jml = Number(jmlPelanggaran) || 0;
  const batas = KONFIG_PELANGGARAN.batas_maksimal;
  if (jml >= batas || alasanSelesai === "PELANGGARAN_3X") {
    return `Ujian Dihentikan Otomatis (${Math.max(jml, batas)}/${batas})`;
  }
  if (jml > 0) {
    return `Peringatan ${jml}/${batas}`;
  }
  return "Tidak ada";
}

function ringkasJenisPelanggaran(riwayat, jumlahPelanggaran) {
  if (Array.isArray(riwayat) && riwayat.length > 0) {
    return riwayat.map((r) => {
      const soalInfo = r.no_soal ? ` (Soal ${r.no_soal})` : "";
      return `P${r.ke}: ${r.jenis_pelanggaran}${soalInfo}`;
    }).join(" | ");
  }
  if ((Number(jumlahPelanggaran) || 0) > 0) {
    return "Meninggalkan layar / pindah aplikasi (data lama)";
  }
  return "Tidak ada";
}

function simpanCheckpointUjian() {
  if (!examState || examState.selesai || !currentUser) return;
  const key = getCheckpointKey(examState.kode_set);
  if (!key) return;
  try {
    const snapshot = {
      submission_id: examState.submission_id,
      seed_sesi: examState.seed_sesi,
      started_at: examState.started_at,
      kode_set: examState.kode_set,
      tipe_soal: examState.tipe_soal,
      urutan_id_soal: examState.soal_list.map((s) => s.id_asli),
      urutan_opsi_map: examState.urutan_opsi_map || {},
      sisa_detik: examState.sisa_detik,
      jawaban_siswa: examState.jawaban_siswa,
      audio_terpakai: examState.audio_terpakai,
      indexAktif: examState.indexAktif,
      pelanggaran_layar: examState.pelanggaran_layar,
      riwayat_pelanggaran: Array.isArray(examState.riwayat_pelanggaran) ? examState.riwayat_pelanggaran : [],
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
   UTILITAS HASH, PRNG AMAN (CYRB128 + MULBERRY32) & ID UNIK
   ========================================================= */
function buatHashCyrb128(str) {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  const teks = String(str || "");
  for (let i = 0, k; i < teks.length; i++) {
    k = teks.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

function buatRngDariSeed(seedStr) {
  const hash = buatHashCyrb128(seedStr);
  let a = hash[0];
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buatHashHexPendek(str) {
  const [h1, h2] = buatHashCyrb128(str);
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function acakArrayDenganRng(arr, rng) {
  const hasil = [...arr];
  for (let i = hasil.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [hasil[i], hasil[j]] = [hasil[j], hasil[i]];
  }
  return hasil;
}

function buatRandomHex(panjangKarakter = 8) {
  const jumlahByte = Math.ceil(panjangKarakter / 2);
  if (window.crypto && typeof window.crypto.getRandomValues === "function") {
    const buf = new Uint8Array(jumlahByte);
    window.crypto.getRandomValues(buf);
    return Array.from(buf).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, panjangKarakter).toUpperCase();
  }
  let out = "";
  while (out.length < panjangKarakter) {
    out += Math.floor(Math.random() * 16).toString(16).toUpperCase();
  }
  return out.slice(0, panjangKarakter);
}

function formatStampWaktu(dateObj) {
  const d = dateObj || new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function buatSubmissionId(kodeSet) {
  const mode = getModeKey().toUpperCase();
  const userPart = String((currentUser && currentUser.username) || "USER")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16) || "USER";
  const setPart = String(kodeSet || "SET")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16) || "SET";
  const stamp = formatStampWaktu(new Date());
  const rand = buatRandomHex(8);
  return `UBT-${mode}-${userPart}-${setPart}-${stamp}-${rand}`;
}

function bangunFingerprintNilai(payload) {
  if (!payload) return "";
  return [
    String(payload.username || "").trim().toLowerCase(),
    String(payload.kode_set || "").trim().toUpperCase(),
    String(Number(payload.tipe_soal) || 1),
    String(parseSkor(payload.skor_reading)),
    String(parseSkor(payload.skor_listening)),
    String(parseSkor(payload.total_skor)),
    String(payload.detail_jawaban || "").trim()
  ].join("|");
}

function pastikanSubmissionIdPayload(payload) {
  if (payload && payload.submission_id && String(payload.submission_id).trim() !== "") {
    return String(payload.submission_id).trim();
  }
  // Kompatibel untuk item antrean lama yang belum memiliki submission_id
  const fp = bangunFingerprintNilai(payload);
  return `LEGACY-${buatHashHexPendek(fp).toUpperCase()}`;
}

function stripTagHtml(str) {
  return String(str || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/* =========================================================
   MANAJEMEN ANTREAN OFFLINE ANTI-DUPLIKASI
   ========================================================= */
function deduplikasiAntrean(daftar) {
  if (!Array.isArray(daftar)) return [];
  const seenSubIds = new Set();
  const seenFp = new Set();
  const hasil = [];

  for (const item of daftar) {
    if (!item || typeof item !== "object") continue;
    const subId = pastikanSubmissionIdPayload(item);
    const salinan = { ...item, submission_id: subId };
    const fp = bangunFingerprintNilai(salinan);
    const keySub = subId.toUpperCase();

    if (seenSubIds.has(keySub)) continue;
    // Hindari duplikat identik tanpa ID berbeda di antrean
    if (subId.startsWith("LEGACY-") && seenFp.has(fp)) continue;

    seenSubIds.add(keySub);
    seenFp.add(fp);
    hasil.push(salinan);
  }
  return hasil;
}

function upsertAntreanNilai(payload) {
  const antreanAwal = deduplikasiAntrean(UBTStorage.ambilAntreanNilai());
  const subId = pastikanSubmissionIdPayload(payload);
  const itemBaru = { ...payload, submission_id: subId };
  const idx = antreanAwal.findIndex((it) => String(it.submission_id || "").toUpperCase() === subId.toUpperCase());
  if (idx >= 0) {
    antreanAwal[idx] = itemBaru;
  } else {
    antreanAwal.push(itemBaru);
  }
  UBTStorage.simpanAntreanNilai(antreanAwal);
}

function hapusDariAntreanNilai(submissionId) {
  if (!submissionId) return;
  const target = String(submissionId).trim().toUpperCase();
  const sisa = deduplikasiAntrean(UBTStorage.ambilAntreanNilai()).filter(
    (it) => String(it.submission_id || "").trim().toUpperCase() !== target
  );
  UBTStorage.simpanAntreanNilai(sisa);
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
      hentikanAudio();
      clearInterval(timerInterval);
      hentikanPollingNotifikasiGuru();
      bersihkanUiNotifikasiGuru();
      if (typeof UBTStorage !== "undefined" && typeof UBTStorage.bersihkanSemuaBlobUrl === "function") {
        UBTStorage.bersihkanSemuaBlobUrl();
      }
      examState = null;
      reviewState = null;
      laporanDataCache = [];
      const btnToggleKunciLogout = document.getElementById("btn-rev-toggle-kunci");
      if (btnToggleKunciLogout) btnToggleKunciLogout.classList.add("hidden");
      isSubmittingUjian = false;
      const fk = document.getElementById("filter-lap-kelas");
      const fp = document.getElementById("filter-lap-paket");
      if (fk) fk.value = "ALL";
      if (fp) fp.value = "ALL";
      const passInp = document.getElementById("input-password");
      const btnPass = document.getElementById("btn-toggle-pass");
      if (passInp) {
        passInp.value = "";
        passInp.type = "password";
      }
      if (btnPass) {
        btnPass.textContent = "Tampilkan";
        btnPass.setAttribute("aria-label", "Tampilkan Sandi");
      }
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

  // Tombol & Modal Notifikasi Pelanggaran (Khusus Guru / Admin)
  const btnNotifDash = document.getElementById("btn-notif-dash");
  if (btnNotifDash) btnNotifDash.addEventListener("click", bukaModalNotifikasiPelanggaran);

  const btnNotifLap = document.getElementById("btn-notif-lap");
  if (btnNotifLap) btnNotifLap.addEventListener("click", bukaModalNotifikasiPelanggaran);

  const btnTutupNotif = document.getElementById("btn-tutup-notif");
  if (btnTutupNotif) {
    btnTutupNotif.addEventListener("click", () => {
      document.getElementById("modal-notif-pelanggaran").classList.add("hidden");
    });
  }

  const btnOkNotif = document.getElementById("btn-ok-notif");
  if (btnOkNotif) {
    btnOkNotif.addEventListener("click", () => {
      document.getElementById("modal-notif-pelanggaran").classList.add("hidden");
    });
  }

  const btnRefreshNotif = document.getElementById("btn-refresh-notif");
  if (btnRefreshNotif) btnRefreshNotif.addEventListener("click", () => cekNotifikasiPelanggaranGuru(true));

  const btnTandaiBaca = document.getElementById("btn-tandai-baca-notif");
  if (btnTandaiBaca) btnTandaiBaca.addEventListener("click", tandaiSemuaNotifDibaca);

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
      clearInterval(timerInterval);
      hentikanAudio();
      UBTStorage.bersihkanSemuaBlobUrl();
      examState = null;
      reviewState = null;
      isSubmittingUjian = false;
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

  const btnToggleKunci = document.getElementById("btn-rev-toggle-kunci");
  if (btnToggleKunci) {
    btnToggleKunci.addEventListener("click", () => {
      if (!reviewState || !reviewState.is_review_paket_tipe1 || !isGuruOnly()) return;
      reviewState.tampil_kunci = !reviewState.tampil_kunci;
      renderSoalReview(reviewState.indexAktif);
    });
  }

  const btnTutupReview = document.getElementById("btn-tutup-review");
  if (btnTutupReview) {
    btnTutupReview.addEventListener("click", () => {
      hentikanAudio();
      const kembali = (reviewState && reviewState.return_view) || "view-hasil";
      if (kembali === "view-dashboard") {
        UBTStorage.bersihkanSemuaBlobUrl();
        reviewState = null;
        if (btnToggleKunci) btnToggleKunci.classList.add("hidden");
      }
      tampilkanView(kembali);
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
    if (document.hidden) {
      if (blurCheckTimer) {
        clearTimeout(blurCheckTimer);
        blurCheckTimer = null;
      }
      simpanCheckpointUjian();
      handlePelanggaranLayar("PINDAH_LAYAR", "Meninggalkan layar / pindah aplikasi");
    } else if (isGuruOrAdmin() && (!examState || examState.selesai)) {
      cekNotifikasiPelanggaranGuru(false);
    }
  });
  window.addEventListener("blur", () => {
    if (!KONFIG_PELANGGARAN.deteksi_blur) return;
    if (!examState || examState.selesai || isSubmittingUjian) return;
    if (blurCheckTimer) clearTimeout(blurCheckTimer);
    blurCheckTimer = setTimeout(() => {
      blurCheckTimer = null;
      if (!examState || examState.selesai || isSubmittingUjian) return;
      if (document.hidden) return;
      if (typeof document.hasFocus === "function" && document.hasFocus()) return;
      simpanCheckpointUjian();
      handlePelanggaranLayar(
        "KEHILANGAN_FOKUS",
        "Layar kehilangan fokus (notifikasi / split-screen / pop-up)"
      );
    }, KONFIG_PELANGGARAN.jeda_cek_blur_ms);
  });
  window.addEventListener("focus", () => {
    if (blurCheckTimer) {
      clearTimeout(blurCheckTimer);
      blurCheckTimer = null;
    }
  });
  window.addEventListener("online", () => {
    sinkronkanAntreanPelanggaran();
    if (isGuruOrAdmin() && (!examState || examState.selesai)) {
      cekNotifikasiPelanggaranGuru(false);
    }
  });
  window.addEventListener("pagehide", simpanCheckpointUjian);
  window.addEventListener("beforeunload", simpanCheckpointUjian);
  window.addEventListener("afterprint", () => {
    const printArea = document.getElementById("print-area");
    if (printArea) printArea.innerHTML = "";
  });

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
  if (!username || !password) {
    errBox.innerText = "Username dan kata sandi wajib diisi.";
    errBox.classList.remove("hidden");
    return;
  }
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
  document.getElementById("dash-nama-siswa").innerText = currentUser.nama_lengkap || "Peserta";
  document.getElementById("dash-username").innerText = currentUser.username || "-";

  const kelasRoleEl = document.getElementById("dash-kelas-role");
  if (kelasRoleEl) {
    const roleLabel = currentUser.role || "SISWA";
    const kelasLabel = currentUser.kelas || "";
    kelasRoleEl.innerText = kelasLabel ? `${roleLabel} • ${kelasLabel}` : roleLabel;
  }

  // Tampilkan tombol Rekap Nilai Kelas & Lonceng Notifikasi khusus GURU / ADMIN_LPK / ADMIN
  const bolehGuru = isGuruOrAdmin();
  const panelGuru = document.getElementById("panel-guru-actions");
  if (panelGuru) {
    panelGuru.classList.toggle("hidden", !bolehGuru);
  }
  const btnNotifDash = document.getElementById("btn-notif-dash");
  if (btnNotifDash) {
    btnNotifDash.classList.toggle("hidden", !bolehGuru);
  }

  cekAntreanOffline();
  sinkronkanAntreanPelanggaran();
  if (bolehGuru) {
    mulaiPollingNotifikasiGuru();
  } else {
    hentikanPollingNotifikasiGuru();
  }
  await muatDaftarPaket();

  // Auto-resume otomatis jika ada ujian yang terputus (khusus siswa)
  if (!isGuruOrAdmin()) {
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
}

function cekAntreanOffline() {
  const antrean = deduplikasiAntrean(UBTStorage.ambilAntreanNilai());
  UBTStorage.simpanAntreanNilai(antrean);
  const banner = document.getElementById("banner-antrean");
  if (banner) {
    if (antrean.length > 0) {
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }
}

async function sinkronkanAntreanNilai() {
  const btn = document.getElementById("btn-kirim-antrean");
  if (!btn || btn.disabled || isSyncingAntrean) return;

  isSyncingAntrean = true;
  btn.disabled = true;
  btn.innerText = "Mengirim...";

  const antrean = deduplikasiAntrean(UBTStorage.ambilAntreanNilai());
  const sisaGagal = [];
  let adaDuplikatDibersihkan = 0;
  let adaDitolakPermanen = 0;
  let pesanTolak = "";

  try {
    for (const item of antrean) {
      const subId = pastikanSubmissionIdPayload(item);
      const itemAman = { ...item, submission_id: subId };

      if (sudahTercatatTerkirimLokal(subId)) {
        adaDuplikatDibersihkan++;
        continue;
      }

      if (inFlightSubmissionIds.has(subId.toUpperCase())) {
        // Sedang dikirim oleh proses lain (misal selesaikanUjian), jangan kirim ganda
        sisaGagal.push(itemAman);
        continue;
      }

      const hasil = await kirimSkorKeServer(itemAman);
      if (hasil.ok) {
        tandaiSudahTerkirimLokal(subId, itemAman.kode_set, "sent");
        if (hasil.duplicate) adaDuplikatDibersihkan++;
      } else if (hasil.permanentReject) {
        tandaiSudahTerkirimLokal(subId, itemAman.kode_set, "rejected_duplicate");
        adaDitolakPermanen++;
        pesanTolak = hasil.message || "Hasil ujian sudah tercatat sebelumnya.";
      } else {
        sisaGagal.push(itemAman);
      }
    }

    UBTStorage.simpanAntreanNilai(deduplikasiAntrean(sisaGagal));
    cekAntreanOffline();

    if (sisaGagal.length === 0) {
      if (adaDitolakPermanen > 0) {
        tampilkanModalAlert("Info Pengiriman", pesanTolak);
      } else if (adaDuplikatDibersihkan > 0) {
        tampilkanModalAlert("Berhasil", "Hasil ujian sudah tersinkronisasi aman (pengiriman ganda otomatis dicegah).");
      } else {
        tampilkanModalAlert("Berhasil", "Semua hasil ujian tertunda berhasil dikirim ke server.");
      }
    } else {
      tampilkanModalAlert("Sebagian Tertunda", "Sebagian data masih menunggu koneksi stabil atau proses pengiriman aktif. Coba lagi beberapa saat.");
    }
  } finally {
    isSyncingAntrean = false;
    btn.disabled = false;
    btn.innerText = "Kirim Sekarang";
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
    const isManualAdmin = Boolean(KONFIG_ACAK.hormati_tipe_manual_admin && currentUser && currentUser.tipe_soal_manual);
    const labelVarian = isManualAdmin
      ? `Tipe ${tipeSet} (Manual)`
      : (KONFIG_ACAK.mode === "auto_aman" ? `Acak Aman (T${tipeSet})` : `Tipe ${tipeSet}`);

    const card = document.createElement("div");
    card.className = "paket-item";
    card.id = `card-paket-${kode}`;

    card.innerHTML = `
      <div class="paket-top">
        <span class="paket-kode">${escapeHtml(kode)}</span>
        <span class="badge ${sudahUnduh ? "badge-read" : "badge-list"}">
          ${sudahUnduh ? "SIAP OFFLINE" : "BELUM DIUNDUH"}
        </span>
      </div>
      <div class="paket-meta">
        Ukuran: ~${escapeHtml(pkt.ukuran_mb || 10)} MB • Varian Soal: ${escapeHtml(labelVarian)}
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
  if (!actBox) return;
  actBox.innerHTML = "";
  if (printRow) {
    printRow.innerHTML = "";
    printRow.classList.add("hidden");
  }

  if (sudahUnduh) {
    const bolehReviewPaket = isGuruOrAdmin();
    const btnMulai = document.createElement("button");
    btnMulai.className = bolehReviewPaket ? "btn btn-accent" : "btn btn-success";
    btnMulai.innerText = bolehReviewPaket ? "📋 Review Ujian (Tipe 1)" : "▶ Mulai Ujian";
    btnMulai.onclick = () => bolehReviewPaket
      ? mulaiReviewTipe1(kode)
      : mulaiUjianDariLokal(kode);

    const btnHapus = document.createElement("button");
    btnHapus.className = "btn btn-light-border";
    btnHapus.style.flex = "0.45";
    btnHapus.innerText = "🗑 Hapus";
    btnHapus.onclick = () => konfirmasiHapusPaket(kode);

    actBox.appendChild(btnMulai);
    actBox.appendChild(btnHapus);

    // Tambah tombol Cetak / Unduh Soal Tipe 1 (PDF) khusus GURU / ADMIN_LPK
    if (isGuruOrAdmin() && printRow) {
      printRow.classList.remove("hidden");

      const btnPdf = document.createElement("button");
      btnPdf.type = "button";
      btnPdf.className = "btn btn-sm btn-outline";
      btnPdf.innerText = "🖨 Cetak / Unduh Soal T1 (PDF)";
      btnPdf.onclick = () => cetakSoalTipe1(kode, btnPdf);

      printRow.appendChild(btnPdf);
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
   MODUL 2: PENGACAKAN SOAL OTOMATIS PALING AMAN & OPSI AMAN
   ========================================================= */
function hitungTipePaket(username, kodeSet) {
  if (KONFIG_ACAK.hormati_tipe_manual_admin && currentUser && currentUser.tipe_soal_manual) {
    const manual = Number(currentUser.tipe_soal);
    if (manual >= 1 && manual <= 4) return manual;
  }
  const gabungan = `${getModeKey()}|${String(username || "").toLowerCase()}|${String(kodeSet || "").toUpperCase()}`;
  const hash = buatHashCyrb128(gabungan);
  return (hash[0] % 4) + 1;
}

function parseIndeksKunci(kunciRaw, jumlahOpsi) {
  if (!jumlahOpsi || jumlahOpsi <= 0) return -1;
  if (typeof kunciRaw === "number" && Number.isInteger(kunciRaw)) {
    return (kunciRaw >= 0 && kunciRaw < jumlahOpsi) ? kunciRaw : -1;
  }
  const teks = String(kunciRaw === null || kunciRaw === undefined ? "" : kunciRaw).trim();
  if (!teks) return -1;
  if (/^\d+$/.test(teks)) {
    const n = Number(teks);
    return (n >= 0 && n < jumlahOpsi) ? n : -1;
  }
  const petaHuruf = { A: 0, B: 1, C: 2, D: 3, E: 4, "①": 0, "②": 1, "③": 2, "④": 3, "⑤": 4 };
  const idx = petaHuruf[teks.toUpperCase()];
  return (idx !== undefined && idx >= 0 && idx < jumlahOpsi) ? idx : -1;
}

function ambilIdGrupEksplisit(soal) {
  if (!soal || typeof soal !== "object") return "";
  const kandidat = soal.grup_id ?? soal.group_id ?? soal.kelompok ?? soal.pair_group ?? soal.id_grup ?? "";
  return String(kandidat).trim().toLowerCase();
}

function isInstruksiMultiSoal(instruksi) {
  const bersih = stripTagHtml(instruksi).toLowerCase();
  if (!bersih) return false;
  return /(하나의\s*(이야기|대화|글)|두\s*개의\s*(질문|물음|문제)|두\s*(질문|문제)|2\s*개의?\s*(질문|물음|문제|문항)|세\s*개의\s*(질문|물음|문제)|3\s*개의?\s*(질문|물음|문제|문항)|two\s+questions|three\s+questions|dua\s+pertanyaan|tiga\s+pertanyaan)/i.test(bersih);
}

function ukuranGrupDariInstruksi(instruksi) {
  const bersih = stripTagHtml(instruksi).toLowerCase();
  if (/(세\s*개의|3\s*개의?|3\s*문항|three\s+questions|tiga\s+pertanyaan)/i.test(bersih)) return 3;
  return 2;
}

function ekstrakRentangHeader(teks) {
  const bersih = stripTagHtml(teks);
  const cocok = bersih.match(/\[\s*(\d{1,2})\s*[-~–]\s*(\d{1,2})\s*\]/);
  if (!cocok) return null;
  const mulai = Number(cocok[1]);
  const akhir = Number(cocok[2]);
  if (!Number.isInteger(mulai) || !Number.isInteger(akhir)) return null;
  if (akhir <= mulai || (akhir - mulai) > 4) return null;
  return { mulai, akhir };
}

function kelompokkanSoalDalamBagian(soalBagian) {
  const n = soalBagian.length;
  if (n <= 1) return soalBagian.map((s) => ({ items: [s], pinned: Boolean(s.jangan_acak || s.kunci_urutan), slotAwal: 0 }));

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  const mapIdKeIdx = new Map();
  const mapGrupEksplisit = new Map();
  const mapAudio = new Map();
  const mapGambar = new Map();
  const mapTeksPanjang = new Map();

  for (let i = 0; i < n; i++) {
    const s = soalBagian[i];
    mapIdKeIdx.set(Number(s.id_asli), i);

    const gId = ambilIdGrupEksplisit(s);
    if (gId) {
      if (!mapGrupEksplisit.has(gId)) mapGrupEksplisit.set(gId, []);
      mapGrupEksplisit.get(gId).push(i);
    }

    const aud = String(s.audio_soal || "").trim().toLowerCase();
    if (aud) {
      if (!mapAudio.has(aud)) mapAudio.set(aud, []);
      mapAudio.get(aud).push(i);
    }

    const img = String(s.gambar_soal || "").trim().toLowerCase();
    if (img) {
      if (!mapGambar.has(img)) mapGambar.set(img, []);
      mapGambar.get(img).push(i);
    }

    const teksNorm = stripTagHtml(s.teks_soal || "").toLowerCase();
    if (teksNorm.length >= 50) {
      if (!mapTeksPanjang.has(teksNorm)) mapTeksPanjang.set(teksNorm, []);
      mapTeksPanjang.get(teksNorm).push(i);
    }
  }

  // 1. Grup eksplisit dari metadata JSON (jika ada)
  for (const idxs of mapGrupEksplisit.values()) {
    if (idxs.length >= 2 && idxs.length <= 6) {
      for (let k = 1; k < idxs.length; k++) union(idxs[0], idxs[k]);
    }
  }

  // 2. Rentang nomor eksplisit di header seperti [39-40] atau [19~20]
  for (let i = 0; i < n; i++) {
    const s = soalBagian[i];
    const rentang = ekstrakRentangHeader(s.instruksi || "") || ekstrakRentangHeader(s.teks_soal || "");
    if (!rentang) continue;
    const idSoalIni = Number(s.id_asli);
    if (!Number.isInteger(idSoalIni) || idSoalIni < rentang.mulai || idSoalIni > rentang.akhir) continue;
    const anggota = [];
    let lengkap = true;
    for (let id = rentang.mulai; id <= rentang.akhir; id++) {
      if (!mapIdKeIdx.has(id)) {
        lengkap = false;
        break;
      }
      anggota.push(mapIdKeIdx.get(id));
    }
    if (lengkap && anggota.length >= 2) {
      for (let k = 1; k < anggota.length; k++) union(anggota[0], anggota[k]);
    }
  }

  // 3. Soal yang berbagi file audio/gambar/bacaan panjang yang sama
  for (const peta of [mapAudio, mapGambar, mapTeksPanjang]) {
    for (const idxs of peta.values()) {
      if (idxs.length >= 2 && idxs.length <= 5) {
        for (let k = 1; k < idxs.length; k++) union(idxs[0], idxs[k]);
      }
    }
  }

  // 4. Instruksi eksplisit multi-pertanyaan berurutan (contoh: Q39 & Q40 "하나의 이야기를 듣고 두 개의 질문에...")
  let i = 0;
  while (i < n) {
    const insNorm = stripTagHtml(soalBagian[i].instruksi || "").toLowerCase();
    if (isInstruksiMultiSoal(insNorm)) {
      let j = i + 1;
      while (j < n && stripTagHtml(soalBagian[j].instruksi || "").toLowerCase() === insNorm) {
        j++;
      }
      const jumlahBeruntun = j - i;
      if (jumlahBeruntun >= 2) {
        const ukuran = ukuranGrupDariInstruksi(insNorm);
        // Bagi menjadi pasangan 2 (atau 3) jika ada lebih dari 1 pasang berturutan
        if (jumlahBeruntun <= ukuran) {
          for (let k = i + 1; k < j; k++) union(i, k);
        } else {
          for (let start = i; start < j; start += ukuran) {
            const end = Math.min(j, start + ukuran);
            for (let k = start + 1; k < end; k++) union(start, k);
          }
        }
      }
      i = j;
    } else {
      i++;
    }
  }

  // Susun blok atomik sesuai urutan kemunculan pertama agar urutan internal tetap terjaga
  const mapBlok = new Map();
  for (let idx = 0; idx < n; idx++) {
    const root = find(idx);
    if (!mapBlok.has(root)) {
      mapBlok.set(root, { items: [], pinned: false, slotAwal: idx });
    }
    const blok = mapBlok.get(root);
    blok.items.push(soalBagian[idx]);
    if (soalBagian[idx].jangan_acak === true || soalBagian[idx].kunci_urutan === true) {
      blok.pinned = true;
    }
  }

  return Array.from(mapBlok.values()).sort((a, b) => a.slotAwal - b.slotAwal);
}

function bangunUrutanSoalAman(daftarSoalRaw, mapSoalAsli, soalJson, tipeAktif, seedUrutan) {
  // Urutan dasar kanonik (gunakan peta_tipe["1"] jika valid, lalu lengkapi nomor yang belum tercantum)
  const semuaIdValid = [];
  const sudahAda = new Set();

  const sumberDasar = (soalJson.peta_tipe && Array.isArray(soalJson.peta_tipe["1"]))
    ? soalJson.peta_tipe["1"]
    : daftarSoalRaw.map((s) => s.id_asli);

  for (const idRaw of sumberDasar) {
    if (mapSoalAsli[idRaw] && !sudahAda.has(idRaw)) {
      semuaIdValid.push(idRaw);
      sudahAda.add(idRaw);
    }
  }
  for (const s of daftarSoalRaw) {
    if (s && s.id_asli !== undefined && mapSoalAsli[s.id_asli] && !sudahAda.has(s.id_asli)) {
      semuaIdValid.push(s.id_asli);
      sudahAda.add(s.id_asli);
    }
  }

  const pakaiManualPeta = (
    KONFIG_ACAK.mode === "peta_tipe" ||
    (KONFIG_ACAK.hormati_tipe_manual_admin && currentUser && currentUser.tipe_soal_manual)
  );

  if (pakaiManualPeta && soalJson.peta_tipe && Array.isArray(soalJson.peta_tipe[String(tipeAktif)])) {
    const hasilManual = [];
    const seenManual = new Set();
    for (const idRaw of soalJson.peta_tipe[String(tipeAktif)]) {
      if (mapSoalAsli[idRaw] && !seenManual.has(idRaw)) {
        hasilManual.push(idRaw);
        seenManual.add(idRaw);
      }
    }
    if (hasilManual.length === semuaIdValid.length && hasilManual.length > 0) {
      return hasilManual;
    }
  }

  // Mode AUTO_AMAN: pisah per bagian (Reading dulu, Listening kemudian), kunci grup berpasangan, acak blok atomik
  try {
    const urutanBagian = [];
    const petaBagian = new Map();

    for (const idAsli of semuaIdValid) {
      const s = mapSoalAsli[idAsli];
      const kunciBagian = String(s.bagian || "Reading").trim().toLowerCase() || "reading";
      if (!petaBagian.has(kunciBagian)) {
        petaBagian.set(kunciBagian, []);
        urutanBagian.push(kunciBagian);
      }
      petaBagian.get(kunciBagian).push(s);
    }

    const hasilFinal = [];
    for (const kunciBagian of urutanBagian) {
      const soalBagian = petaBagian.get(kunciBagian);
      const daftarBlok = kelompokkanSoalDalamBagian(soalBagian);

      // Pisahkan blok yang dikunci posisinya (jangan_acak/kunci_urutan) dan blok yang bebas diacak
      const blokTetap = [];
      const indeksBebas = [];
      const blokBebas = [];

      daftarBlok.forEach((blok, pos) => {
        if (blok.pinned) {
          blokTetap.push({ pos, blok });
        } else {
          indeksBebas.push(pos);
          blokBebas.push(blok);
        }
      });

      const rngBagian = buatRngDariSeed(`${seedUrutan}|BAGIAN:${kunciBagian}`);
      const blokTeracak = acakArrayDenganRng(blokBebas, rngBagian);

      const hasilBlok = new Array(daftarBlok.length);
      blokTetap.forEach(({ pos, blok }) => {
        hasilBlok[pos] = blok;
      });
      indeksBebas.forEach((pos, idxAcak) => {
        hasilBlok[pos] = blokTeracak[idxAcak];
      });

      for (const blok of hasilBlok) {
        if (!blok) continue;
        for (const item of blok.items) {
          hasilFinal.push(item.id_asli);
        }
      }
    }

    // Validasi integritas akhir: jumlah dan isi ID harus 100% utuh tanpa duplikasi
    const uniqueCheck = new Set(hasilFinal);
    if (hasilFinal.length === semuaIdValid.length && uniqueCheck.size === semuaIdValid.length) {
      return hasilFinal;
    }
    return semuaIdValid;
  } catch (err) {
    return semuaIdValid;
  }
}

function bolehAcakOpsi(soal, opsiAsli, kunciAsli) {
  if (!Array.isArray(opsiAsli) || opsiAsli.length < 2) return false;
  if (kunciAsli < 0 || kunciAsli >= opsiAsli.length) return false;

  // Aturan opt-out eksplisit per soal
  if (soal.acak_opsi === false || soal.jangan_acak_opsi === true) return false;

  const modeOpsi = String(soal.mode_opsi || "teks").trim().toLowerCase();

  // Mode gabungan 1 audio utuh (semua opsi dibacakan berurutan di satu MP3) tidak boleh diacak
  if (modeOpsi === "audio_only") return false;

  // Sub-klip audio_opsi sering berisi pelafalan nomor "1번/2번/3번/4번" sehingga default dikunci
  if (modeOpsi === "audio_opsi") {
    return soal.acak_opsi === true ? true : Boolean(KONFIG_ACAK.acak_opsi_audio);
  }

  // Opsi gambar mengikuti sakelar KONFIG_ACAK.acak_opsi_gambar (ubah ke false jika gambar memuat label ①②③④)
  if (modeOpsi === "gambar") {
    return soal.acak_opsi === true ? true : Boolean(KONFIG_ACAK.acak_opsi_gambar);
  }

  // Mode teks
  if (!KONFIG_ACAK.acak_opsi_teks && soal.acak_opsi !== true) return false;

  const teksBersih = opsiAsli.map((t) => stripTagHtml(t));

  // 1. Kunci jika seluruh opsi hanyalah penanda ①②③④ / 1-4 / A-D (opsi asli menyatu di gambar soal)
  const semuaPlaceholder = teksBersih.every((t) => /^[①②③④⑤⑥⑦⑧⑨⑩1-9A-Da-d가-라]\.?$/.test(t));
  if (semuaPlaceholder) return false;

  // 2. Kunci jika seluruh opsi diawali label nomor/huruf bawaan (contoh: "① ...", "1. ...", "A) ...")
  const semuaBerlabelUrut = teksBersih.every((t) => /^([①②③④⑤]|([1-4]|[A-Da-d])[\.\)]\s+)/.test(t));
  if (semuaBerlabelUrut) return false;

  // 3. Kunci jika salah satu opsi merujuk ke urutan/gabungan opsi lain ("semua benar", "모두 맞", "①과 ②", dsb.)
  const polaRujukan = /(모두\s*(다\s*)?(맞|틀|정답|해당|옳|아닙)|모두가\s*(정답|맞|틀)|전부\s*(다\s*)?(맞|틀|정답|해당)|위의?\s*(내용|것|모두|보기)|위에\s*없|정답[이은]?\s*없|알맞은\s*것이\s*없|해당\s*사항이?\s*없|[①②③④⑤].{0,6}[①②③④⑤]|[1-4]\s*번\s*(과|와|및|,)|semua\s*(benar|salah|jawaban|di\s*atas)|di\s*atas\s*(benar|salah)|tidak\s*ada\s*(jawaban|yang\s*benar)|bukan\s*salah\s*satu|\b[a-d1-4]\s*dan\s*[a-d1-4]\b|all\s+of\s+the\s+above|none\s+of\s+the\s+above|both\s+[a-d1-4]\s+and\s+[a-d1-4])/i;
  if (teksBersih.some((t) => polaRujukan.test(t))) return false;

  return true;
}

function validasiPermutasiOpsi(perm, panjangOpsi) {
  if (!Array.isArray(perm) || perm.length !== panjangOpsi) return false;
  const seen = new Set();
  for (const v of perm) {
    if (!Number.isInteger(v) || v < 0 || v >= panjangOpsi || seen.has(v)) return false;
    seen.add(v);
  }
  return seen.size === panjangOpsi;
}

async function mulaiUjianDariLokal(kodeSet) {
  if (isGuruOrAdmin()) return mulaiReviewTipe1(kodeSet);
  const paket = await UBTStorage.ambilPaket(kodeSet);
  if (!paket) {
    tampilkanModalAlert("Error", "Data paket tidak ditemukan di memori lokal.");
    return;
  }

  terapkanAturanModeLpk();
  hentikanPollingNotifikasiGuru();
  UBTStorage.bersihkanSemuaBlobUrl();
  isSubmittingUjian = false;
  lastViolationAtMs = 0;

  const btnSelesai = document.getElementById("btn-selesai");
  if (btnSelesai) btnSelesai.disabled = false;

  const soalJson = paket.soal_json;
  const mediaBlobs = paket.media_blobs || {};
  const meta = soalJson.metadata || {};

  const mediaUrls = {};
  for (const pathKey of Object.keys(mediaBlobs)) {
    mediaUrls[pathKey] = UBTStorage.buatBlobUrl(mediaBlobs[pathKey]);
  }

  const tipeAktif = hitungTipePaket(currentUser.username, kodeSet);
  const daftarSoalRaw = Array.isArray(soalJson.daftar_soal) ? soalJson.daftar_soal : [];
  const mapSoalAsli = {};
  daftarSoalRaw.forEach((s) => {
    if (s && s.id_asli !== undefined && mapSoalAsli[s.id_asli] === undefined) {
      mapSoalAsli[s.id_asli] = s;
    }
  });

  const checkpoint = muatCheckpointUjian(kodeSet);
  const seedSesi = (checkpoint && checkpoint.seed_sesi)
    ? String(checkpoint.seed_sesi)
    : `${getModeKey()}|${String(currentUser.username || "").toLowerCase()}|${kodeSet.toUpperCase()}|T${tipeAktif}|V2`;
  const submissionIdSesi = (checkpoint && checkpoint.submission_id)
    ? String(checkpoint.submission_id)
    : buatSubmissionId(kodeSet);
  const startedAtSesi = (checkpoint && checkpoint.started_at)
    ? checkpoint.started_at
    : Date.now();

  // Gunakan urutan dari checkpoint jika valid agar jawaban tersimpan tidak pernah tertukar
  let urutanId = [];
  if (checkpoint && Array.isArray(checkpoint.urutan_id_soal)) {
    const idUnikCp = [...new Set(checkpoint.urutan_id_soal.filter((id) => Boolean(mapSoalAsli[id])))];
    const totalValid = Object.keys(mapSoalAsli).length;
    if (idUnikCp.length === totalValid && totalValid > 0) {
      urutanId = idUnikCp;
    }
  }
  if (urutanId.length === 0) {
    urutanId = bangunUrutanSoalAman(daftarSoalRaw, mapSoalAsli, soalJson, tipeAktif, seedSesi);
  }

  if (urutanId.length === 0) {
    tampilkanModalAlert("Error", "Isi paket soal tidak valid atau kosong.");
    return;
  }

  const opsiMapCp = (checkpoint && checkpoint.urutan_opsi_map && typeof checkpoint.urutan_opsi_map === "object")
    ? checkpoint.urutan_opsi_map
    : {};
  const urutanOpsiMapBaru = {};

  const daftarSoalSesi = urutanId.map((idAsli, idxTampil) => {
    const asli = mapSoalAsli[idAsli];
    const opsiAsli = Array.isArray(asli.opsi) ? asli.opsi : [];
    const kunciAsli = parseIndeksKunci(asli.kunci, opsiAsli.length);
    const indeksAwal = opsiAsli.map((_, i) => i);

    let indeksAcak = indeksAwal;
    const savedPerm = opsiMapCp[String(idAsli)];

    if (savedPerm && validasiPermutasiOpsi(savedPerm, opsiAsli.length)) {
      indeksAcak = savedPerm;
    } else if (bolehAcakOpsi(asli, opsiAsli, kunciAsli)) {
      const rngOpsi = buatRngDariSeed(`${seedSesi}|OPT:${idAsli}`);
      indeksAcak = acakArrayDenganRng(indeksAwal, rngOpsi);
    }

    urutanOpsiMapBaru[String(idAsli)] = indeksAcak;

    const opsiTampil = indeksAcak.map((idxLama) => opsiAsli[idxLama]);
    const kunciBaru = kunciAsli >= 0 ? indeksAcak.indexOf(kunciAsli) : -1;
    const modeOpsi = asli.mode_opsi || "teks";

    return {
      no_tampil: idxTampil + 1,
      id_asli: asli.id_asli,
      bagian: asli.bagian || "Reading",
      instruksi: asli.instruksi || "",
      teks_soal: asli.teks_soal || "",
      gambar_url: asli.gambar_soal ? (mediaUrls[asli.gambar_soal] || "") : "",
      audio_url: asli.audio_soal ? (mediaUrls[asli.audio_soal] || "") : "",
      mode_opsi: modeOpsi,
      urutan_opsi: indeksAcak,
      opsi_tampil: opsiTampil,
      opsi_audio_urls: modeOpsi === "audio_opsi"
        ? opsiTampil.map((pathMp3) => mediaUrls[pathMp3] || "")
        : [],
      opsi_gambar_urls: modeOpsi === "gambar"
        ? opsiTampil.map((pathImg) => mediaUrls[pathImg] || "")
        : [],
      kunci_benar: kunciBaru
    };
  });

  const validCheckpoint = checkpoint &&
    Array.isArray(checkpoint.jawaban_siswa) &&
    checkpoint.jawaban_siswa.length === daftarSoalSesi.length;

  examState = {
    submission_id: submissionIdSesi,
    seed_sesi: seedSesi,
    started_at: startedAtSesi,
    kode_set: kodeSet,
    tipe_soal: tipeAktif,
    urutan_opsi_map: urutanOpsiMapBaru,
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
    riwayat_pelanggaran: validCheckpoint && Array.isArray(checkpoint.riwayat_pelanggaran)
      ? checkpoint.riwayat_pelanggaran
      : [],
    alasan_selesai: "NORMAL",
    selesai: false
  };

  // Pengaman resume: jika checkpoint sudah mencapai batas pelanggaran maksimal, langsung akhiri ujian
  if (examState.pelanggaran_layar >= KONFIG_PELANGGARAN.batas_maksimal) {
    tampilkanModalAlert(
      `Ujian Dihentikan Otomatis (${examState.pelanggaran_layar} / ${KONFIG_PELANGGARAN.batas_maksimal})`,
      "Sesi ujian sebelumnya telah mencapai batas pelanggaran maksimal. Jawaban Anda dikumpulkan otomatis."
    );
    selesaikanUjian(true, "PELANGGARAN_3X");
    return;
  }

  simpanCheckpointUjian();
  const isManualAdmin = Boolean(KONFIG_ACAK.hormati_tipe_manual_admin && currentUser && currentUser.tipe_soal_manual);
  document.getElementById("exam-tipe-badge").innerText = (!isManualAdmin && KONFIG_ACAK.mode === "auto_aman")
    ? `Acak T${tipeAktif}`
    : `Tipe ${tipeAktif}`;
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
  const bagianLabel = (s.bagian || "Reading").toString().trim();
  const isReading = bagianLabel.toLowerCase() === "reading";
  badgeBagian.innerText = bagianLabel.toUpperCase();
  badgeBagian.className = `badge ${isReading ? "badge-read" : "badge-list"}`;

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

      // Kunci kuota audio berdasarkan indeks asli opsi agar tetap akurat
      const idxOpsiAsli = Array.isArray(soal.urutan_opsi) ? soal.urutan_opsi[idxOpsi] : idxOpsi;
      const kunciOpsiAud = `opsi_${soal.id_asli}_${idxOpsiAsli}`;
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
  if (!examState || examState.selesai) return;
  examState.jawaban_siswa[idxSoal] = idxOpsi;
  simpanCheckpointUjian();
  const container = document.getElementById("opsi-container");
  if (!container) return;
  const items = container.querySelectorAll(".opsi-item, .opsi-card-img, .opsi-audio-row");
  if (items.length > idxOpsi) {
    items.forEach((el, i) => {
      el.classList.toggle("selected", i === idxOpsi);
    });
  } else {
    renderOpsiUjian(examState.soal_list[idxSoal], idxSoal);
  }
}

function putarAudioFile(url, onEndedCallback) {
  hentikanAudio();
  if (!globalAudio) {
    if (typeof onEndedCallback === "function") onEndedCallback();
    return;
  }
  currentAudioPlayState = { onEnded: onEndedCallback };
  globalAudio.src = url;
  globalAudio.play().catch(() => {
    if (typeof onEndedCallback === "function") onEndedCallback();
    currentAudioPlayState = null;
  });
}

function hentikanAudio() {
  if (globalAudio) {
    globalAudio.pause();
    globalAudio.currentTime = 0;
  }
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
      selesaikanUjian(true, "WAKTU_HABIS");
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
   MODUL 4: ANTI-CHEAT, PENCATATAN JENIS/SANKSI & LAPOR REAL-TIME
   ========================================================= */
function handlePelanggaranLayar(kodeJenis = "PINDAH_LAYAR", labelJenis = "Meninggalkan layar / pindah aplikasi") {
  if (!examState || examState.selesai || isSubmittingUjian) return;
  const batas = KONFIG_PELANGGARAN.batas_maksimal;
  if ((Number(examState.pelanggaran_layar) || 0) >= batas) return;

  const sekarangMs = Date.now();
  if (sekarangMs - lastViolationAtMs < KONFIG_PELANGGARAN.debounce_ms) return;
  lastViolationAtMs = sekarangMs;

  examState.pelanggaran_layar = (Number(examState.pelanggaran_layar) || 0) + 1;
  const ke = examState.pelanggaran_layar;
  const isSanksiAkhir = ke >= batas;
  const alasanSelesai = isSanksiAkhir ? "PELANGGARAN_3X" : "";
  const sanksiTeks = hitungLabelSanksi(ke, alasanSelesai);

  const soalAktif = examState.soal_list[examState.indexAktif];
  const labelNoSoal = soalAktif ? `${soalAktif.no_tampil} (#${soalAktif.id_asli})` : "-";
  const sisaWaktuStr = formatSisaWaktu(examState.sisa_detik);
  const waktuWibStr = formatWibSekarang(new Date(sekarangMs));
  const eventId = `${examState.submission_id}-P${ke}`;

  const entriPelanggaran = {
    event_id: eventId,
    ke: ke,
    kode_jenis: kodeJenis,
    jenis_pelanggaran: labelJenis,
    sanksi: sanksiTeks,
    no_soal: labelNoSoal,
    sisa_waktu: sisaWaktuStr,
    waktu_kejadian: waktuWibStr
  };

  if (!Array.isArray(examState.riwayat_pelanggaran)) {
    examState.riwayat_pelanggaran = [];
  }
  examState.riwayat_pelanggaran.push(entriPelanggaran);
  simpanCheckpointUjian();

  // Kirim log pelanggaran ke server secara real-time (dengan antrean offline bila sinyal terputus)
  const payloadLog = {
    action: "lapor_pelanggaran",
    event_id: eventId,
    submission_id: examState.submission_id,
    username: currentUser ? currentUser.username : "",
    nama_lengkap: currentUser ? currentUser.nama_lengkap : "",
    kelas: currentUser ? (currentUser.kelas || "") : "",
    kode_set: examState.kode_set,
    pelanggaran_ke: ke,
    kode_jenis: kodeJenis,
    jenis_pelanggaran: labelJenis,
    sanksi: sanksiTeks,
    no_soal: labelNoSoal,
    sisa_waktu: sisaWaktuStr,
    waktu_kejadian: waktuWibStr
  };
  upsertAntreanPelanggaran(payloadLog);
  kirimDanBersihkanLogPelanggaran(payloadLog);

  if (isSanksiAkhir) {
    tampilkanModalAlert(
      `Ujian Dihentikan Otomatis (${ke} / ${batas})`,
      `Jenis: ${labelJenis}
Sanksi: ${sanksiTeks}

Anda telah mencapai batas pelanggaran. Jawaban Anda dikumpulkan secara otomatis dan tercatat di laporan pengajar.`
    );
    selesaikanUjian(true, "PELANGGARAN_3X");
  } else {
    tampilkanModalAlert(
      `Peringatan Pelanggaran (${ke} / ${batas})`,
      `Jenis: ${labelJenis}
Sanksi: ${sanksiTeks}

Dilarang meninggalkan layar ujian atau membuka aplikasi/notifikasi lain! Pada pelanggaran ke-${batas} ujian akan langsung dihentikan.`
    );
  }
}

async function kirimLogPelanggaranKeServer(payload) {
  const apiUrl = getApiUrl();
  const payloadFinal = { ...payload, action: "lapor_pelanggaran" };
  try {
    try {
      const resPost = await fetchDenganTimeout(
        apiUrl,
        {
          method: "POST",
          redirect: "follow",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(payloadFinal)
        },
        15000
      );
      const dataPost = await resPost.json();
      return Boolean(dataPost && (dataPost.status === "success" || dataPost.status === "ok"));
    } catch (errPost) {
      const params = new URLSearchParams(payloadFinal).toString();
      const getUrl = `${apiUrl}?${params}`;
      if (getUrl.length > MAX_URL_GET_FALLBACK) return false;
      const resGet = await fetchDenganTimeout(getUrl, { method: "GET", redirect: "follow" }, 15000);
      const dataGet = await resGet.json();
      return Boolean(dataGet && (dataGet.status === "success" || dataGet.status === "ok"));
    }
  } catch (e) {
    return false;
  }
}

async function kirimDanBersihkanLogPelanggaran(payload) {
  const ok = await kirimLogPelanggaranKeServer(payload);
  if (ok) {
    hapusDariAntreanPelanggaran(payload.event_id);
  }
  return ok;
}

async function sinkronkanAntreanPelanggaran() {
  if (isSyncingPelanggaran || !currentUser) return;
  const antrean = ambilAntreanPelanggaran();
  if (antrean.length === 0) return;

  isSyncingPelanggaran = true;
  try {
    for (const item of antrean) {
      const ok = await kirimLogPelanggaranKeServer(item);
      if (ok) hapusDariAntreanPelanggaran(item.event_id);
    }
  } finally {
    isSyncingPelanggaran = false;
  }
}

/* =========================================================
   MODUL 5: PENILAIAN SKALA 100, DETAIL JAWABAN & ANTI-DUPLIKASI
   ========================================================= */
function konfirmasiSelesaiUjian() {
  if (!examState || examState.selesai || isSubmittingUjian) return;
  const kosong = examState.jawaban_siswa.filter((j) => j === null).length;
  const pesan = kosong > 0
    ? `Masih ada ${kosong} soal yang belum dijawab. Yakin ingin mengakhiri ujian sekarang?`
    : "Semua soal sudah terjawab. Yakin ingin mengumpulkan jawaban sekarang?";

  tampilkanModalKonfirmasi("Selesaikan Ujian?", pesan, () => selesaikanUjian(false, "NORMAL"));
}

function susunDetailJawabanString(soalList, jawabanSiswa) {
  const huruf = ["A", "B", "C", "D"];
  return soalList.map((s, idx) => {
    const jwb = jawabanSiswa[idx];
    const labelNo = `${s.no_tampil}(#${s.id_asli})`;
    if (jwb === null || jwb === undefined) {
      return `${labelNo}:-`;
    }
    const simbol = jwb === s.kunci_benar ? "✓" : "✗";
    return `${labelNo}:${huruf[jwb] || (jwb + 1)}${simbol}`;
  }).join(", ");
}

async function selesaikanUjian(otomatis, alasanSelesaiParam) {
  // Pengaman lapis 1: kunci sinkron agar double-click / timer / pelanggaran tidak pernah berjalan ganda
  if (!examState || examState.selesai || isSubmittingUjian) return;
  isSubmittingUjian = true;
  examState.selesai = true;

  const alasanFinal = (alasanSelesaiParam || (
    (Number(examState.pelanggaran_layar) || 0) >= KONFIG_PELANGGARAN.batas_maksimal
      ? "PELANGGARAN_3X"
      : (otomatis ? "WAKTU_HABIS" : "NORMAL")
  )).toString().trim().toUpperCase();
  examState.alasan_selesai = alasanFinal;

  const btnSelesai = document.getElementById("btn-selesai");
  if (btnSelesai) btnSelesai.disabled = true;

  // Tutup modal konfirmasi hanya untuk submit manual (biarkan peringatan pelanggaran ke-3 tetap terlihat)
  if (!otomatis && alasanFinal === "NORMAL") {
    const modalAlert = document.getElementById("modal-alert");
    if (modalAlert) modalAlert.classList.add("hidden");
  }

  hapusCheckpointUjian(examState.kode_set);
  clearInterval(timerInterval);
  hentikanAudio();

  const sesi = examState;
  let benarReading = 0;
  let benarListening = 0;

  sesi.soal_list.forEach((s, idx) => {
    const jwb = sesi.jawaban_siswa[idx];
    if (jwb !== null && jwb === s.kunci_benar) {
      if ((s.bagian || "").toString().trim().toLowerCase() === "reading") benarReading++;
      else benarListening++;
    }
  });

  const bobot = sesi.bobot_per_soal;
  const skorReading = Math.round(benarReading * bobot * 10) / 10;
  const skorListening = Math.round(benarListening * bobot * 10) / 10;
  const totalSkor = Math.round((skorReading + skorListening) * 10) / 10;
  const totalBenar = benarReading + benarListening;
  const isLulus = totalSkor >= sesi.nilai_lulus;
  const detailJawabanStr = susunDetailJawabanString(sesi.soal_list, sesi.jawaban_siswa);
  const submissionId = pastikanSubmissionIdPayload({
    submission_id: sesi.submission_id,
    username: currentUser.username,
    kode_set: sesi.kode_set,
    tipe_soal: sesi.tipe_soal,
    skor_reading: skorReading,
    skor_listening: skorListening,
    total_skor: totalSkor,
    detail_jawaban: detailJawabanStr
  });

  tampilkanView("view-hasil");
  document.getElementById("hasil-kode-set").innerText = `${sesi.kode_set} • Tipe ${sesi.tipe_soal}`;
  document.getElementById("hasil-nama-siswa").innerText = currentUser.nama_lengkap;
  document.getElementById("hasil-total-skor").innerText = totalSkor;
  document.getElementById("hasil-jumlah-benar").innerText = `Benar: ${totalBenar} / ${sesi.soal_list.length} Soal`;
  document.getElementById("hasil-skor-reading").innerText = skorReading;
  document.getElementById("hasil-skor-listening").innerText = skorListening;

  const jmlPelanggaran = Number(sesi.pelanggaran_layar) || 0;
  const riwayatPel = Array.isArray(sesi.riwayat_pelanggaran) ? sesi.riwayat_pelanggaran : [];
  const jenisPelRingkas = ringkasJenisPelanggaran(riwayatPel, jmlPelanggaran);
  const sanksiFinal = hitungLabelSanksi(jmlPelanggaran, alasanFinal);

  const badgeStatus = document.getElementById("hasil-status-badge");
  badgeStatus.innerText = isLulus ? `LULUS (≥ ${sesi.nilai_lulus})` : `BELUM LULUS (< ${sesi.nilai_lulus})`;
  badgeStatus.className = `status-pill ${isLulus ? "status-lulus" : "status-gagal"}`;

  const pelInfoBox = document.getElementById("hasil-pelanggaran-info");
  if (pelInfoBox) {
    if (jmlPelanggaran > 0 || alasanFinal === "PELANGGARAN_3X") {
      const isBerat = jmlPelanggaran >= KONFIG_PELANGGARAN.batas_maksimal || alasanFinal === "PELANGGARAN_3X";
      pelInfoBox.className = `alert ${isBerat ? "alert-danger" : "alert-warning"}`;
      pelInfoBox.innerHTML =
        `<div><strong>Sanksi: ${escapeHtml(sanksiFinal)}</strong> (${jmlPelanggaran}x pelanggaran)</div>` +
        `<div style="font-size:12px; font-weight:500; margin-top:4px;">Jenis: ${escapeHtml(jenisPelRingkas)}</div>`;
      pelInfoBox.classList.remove("hidden");
    } else if (alasanFinal === "WAKTU_HABIS") {
      pelInfoBox.className = "alert alert-warning";
      pelInfoBox.innerText = "Ujian berakhir otomatis karena waktu habis.";
      pelInfoBox.classList.remove("hidden");
    } else {
      pelInfoBox.classList.add("hidden");
      pelInfoBox.innerText = "";
    }
  }

  reviewState = {
    kode_set: sesi.kode_set,
    soal_list: sesi.soal_list,
    jawaban_siswa: sesi.jawaban_siswa,
    data_pembahasan: null,
    mode_pembahasan: false,
    is_review_paket_tipe1: false,
    return_view: "view-hasil",
    boleh_tampil_kunci: false,
    tampil_kunci: false,
    indexAktif: 0
  };

  if (window.IS_LPK_MODE) {
    const btnPembahasan = document.getElementById("btn-buka-pembahasan");
    if (btnPembahasan) btnPembahasan.remove();
  } else {
    cekKetersediaanPembahasan(sesi.kode_set);
  }

  const payloadNilai = {
    action: "submit_nilai",
    submission_id: submissionId,
    username: currentUser.username,
    nama_lengkap: currentUser.nama_lengkap,
    kelas: currentUser.kelas || "",
    kode_set: sesi.kode_set,
    tipe_soal: sesi.tipe_soal,
    skor_reading: skorReading,
    skor_listening: skorListening,
    total_skor: totalSkor,
    status_lulus: isLulus ? "LULUS" : "TIDAK LULUS",
    jumlah_pelanggaran: jmlPelanggaran,
    jenis_pelanggaran: jenisPelRingkas,
    sanksi: sanksiFinal,
    alasan_selesai: alasanFinal,
    riwayat_pelanggaran_json: riwayatPel.length > 0 ? JSON.stringify(riwayatPel) : "",
    detail_jawaban: detailJawabanStr
  };

  const syncInfo = document.getElementById("hasil-sync-info");

  // Pengaman lapis 2: cek log lokal bila ID sesi ini sudah pernah berhasil tercatat
  if (sudahTercatatTerkirimLokal(submissionId)) {
    syncInfo.innerText = "✔ Nilai sesi ini sudah tercatat di server (duplikat dicegah).";
    isSubmittingUjian = false;
    return;
  }

  // Sinkronkan antrean log pelanggaran yang mungkin masih tertunda saat offline
  sinkronkanAntreanPelanggaran();

  // Simpan ke antrean lebih dulu (write-ahead) agar tidak hilang jika aplikasi tertutup saat proses kirim
  upsertAntreanNilai(payloadNilai);
  syncInfo.innerText = "Menyimpan hasil ke server...";

  const hasil = await kirimSkorKeServer(payloadNilai);

  if (hasil.ok) {
    tandaiSudahTerkirimLokal(submissionId, sesi.kode_set, "sent");
    hapusDariAntreanNilai(submissionId);
    cekAntreanOffline();
    syncInfo.innerText = hasil.duplicate
      ? "✔ Nilai sudah tercatat di server (pengiriman ganda dicegah)."
      : "✔ Nilai berhasil tercatat di server.";
  } else if (hasil.permanentReject) {
    tandaiSudahTerkirimLokal(submissionId, sesi.kode_set, "rejected_duplicate");
    hapusDariAntreanNilai(submissionId);
    cekAntreanOffline();
    syncInfo.innerText = `ℹ ${hasil.message || "Hasil ujian paket ini sudah tercatat sebelumnya."}`;
  } else {
    cekAntreanOffline();
    syncInfo.innerText = "⚠ Offline: Nilai disimpan aman di HP dan akan dikirim saat online.";
  }

  isSubmittingUjian = false;
}

async function fetchDenganTimeout(url, options, timeoutMs) {
  if (typeof AbortController === "undefined") {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const idTimer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(idTimer);
  }
}

function terjemahkanResponsSubmit(data) {
  if (!data || typeof data !== "object") {
    return { ok: false, duplicate: false, permanentReject: false, retryable: true, message: "Respons server tidak valid." };
  }
  const isOk = data.status === "success" || data.status === "ok";
  if (isOk) {
    return {
      ok: true,
      duplicate: Boolean(data.duplicate),
      permanentReject: false,
      retryable: false,
      message: data.message || "Nilai berhasil direkam."
    };
  }
  if (data.code === "ALREADY_SUBMITTED" || data.retryable === false) {
    return {
      ok: false,
      duplicate: Boolean(data.duplicate),
      permanentReject: true,
      retryable: false,
      message: data.message || "Hasil ujian sudah tercatat sebelumnya."
    };
  }
  return {
    ok: false,
    duplicate: false,
    permanentReject: false,
    retryable: true,
    message: data.message || "Gagal mengirim nilai ke server."
  };
}

async function kirimSkorKeServer(payload) {
  const subId = pastikanSubmissionIdPayload(payload);
  const keyFlight = subId.toUpperCase();
  const payloadFinal = { ...payload, action: "submit_nilai", submission_id: subId };

  // Pengaman lapis 3: cegah 2 request HTTP bersamaan untuk submission_id yang sama
  if (inFlightSubmissionIds.has(keyFlight)) {
    return {
      ok: false,
      duplicate: false,
      permanentReject: false,
      retryable: true,
      message: "Pengiriman sedang berlangsung."
    };
  }

  inFlightSubmissionIds.add(keyFlight);
  try {
    const apiUrl = getApiUrl();

    // Utamakan POST text/plain (tanpa CORS preflight di Apps Script & bebas batas panjang URL)
    try {
      const resPost = await fetchDenganTimeout(
        apiUrl,
        {
          method: "POST",
          redirect: "follow",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(payloadFinal)
        },
        SUBMIT_TIMEOUT_MS
      );
      const dataPost = await resPost.json();
      return terjemahkanResponsSubmit(dataPost);
    } catch (errPost) {
      // Fallback ke GET hanya jika URL cukup pendek (hilangkan JSON riwayat agar URL tidak membengkak)
      const payloadGet = { ...payloadFinal };
      delete payloadGet.riwayat_pelanggaran_json;
      const params = new URLSearchParams(payloadGet).toString();
      const getUrl = `${apiUrl}?${params}`;
      if (getUrl.length > MAX_URL_GET_FALLBACK) {
        return {
          ok: false,
          duplicate: false,
          permanentReject: false,
          retryable: true,
          message: "Koneksi gagal saat mengirim hasil ujian."
        };
      }
      const resGet = await fetchDenganTimeout(getUrl, { method: "GET", redirect: "follow" }, SUBMIT_TIMEOUT_MS);
      const dataGet = await resGet.json();
      return terjemahkanResponsSubmit(dataGet);
    }
  } catch (e) {
    return {
      ok: false,
      duplicate: false,
      permanentReject: false,
      retryable: true,
      message: "Tidak dapat terhubung ke server."
    };
  } finally {
    inFlightSubmissionIds.delete(keyFlight);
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
  reviewState.is_review_paket_tipe1 = false;
  reviewState.return_view = "view-hasil";
  reviewState.boleh_tampil_kunci = false;
  reviewState.tampil_kunci = false;
  document.getElementById("rev-judul-mode").innerText = denganPembahasan ? "PEMBAHASAN SOAL" : "REVIEW JAWABAN";
  tampilkanView("view-review");
  renderSoalReview(0);
}

async function mulaiReviewTipe1(kodeSet) {
  if (!isGuruOrAdmin()) return;
  const paket = await UBTStorage.ambilPaket(kodeSet);
  if (!paket || !paket.soal_json) {
    tampilkanModalAlert("Error", `Paket ${kodeSet} tidak ditemukan di memori lokal.`);
    return;
  }

  terapkanAturanModeLpk();
  hentikanAudio();
  UBTStorage.bersihkanSemuaBlobUrl();
  examState = null;

  const soalJson = paket.soal_json;
  const mediaBlobs = paket.media_blobs || {};
  const mediaUrls = {};
  for (const pathKey of Object.keys(mediaBlobs)) {
    mediaUrls[pathKey] = UBTStorage.buatBlobUrl(mediaBlobs[pathKey]);
  }

  const daftarSoalRaw = Array.isArray(soalJson.daftar_soal) ? soalJson.daftar_soal : [];
  const mapSoalAsli = {};
  daftarSoalRaw.forEach((s) => {
    if (s && s.id_asli !== undefined && mapSoalAsli[s.id_asli] === undefined) {
      mapSoalAsli[s.id_asli] = s;
    }
  });

  const sumberUrutan = (soalJson.peta_tipe && Array.isArray(soalJson.peta_tipe["1"]))
    ? soalJson.peta_tipe["1"]
    : daftarSoalRaw.map((s) => s.id_asli);
  const urutanId = [];
  const seen = new Set();
  for (const idRaw of sumberUrutan) {
    if (mapSoalAsli[idRaw] && !seen.has(idRaw)) {
      urutanId.push(idRaw);
      seen.add(idRaw);
    }
  }
  for (const s of daftarSoalRaw) {
    if (s && s.id_asli !== undefined && mapSoalAsli[s.id_asli] && !seen.has(s.id_asli)) {
      urutanId.push(s.id_asli);
      seen.add(s.id_asli);
    }
  }

  if (!urutanId.length) {
    tampilkanModalAlert("Error", "Isi paket soal tidak valid atau kosong.");
    return;
  }

  const daftarSoalReview = urutanId.map((idAsli, idxTampil) => {
    const asli = mapSoalAsli[idAsli];
    const opsiAsli = Array.isArray(asli.opsi) ? asli.opsi : [];
    const modeOpsi = asli.mode_opsi || "teks";
    const kunciAsli = parseIndeksKunci(asli.kunci, opsiAsli.length);

    return {
      no_tampil: idxTampil + 1,
      id_asli: asli.id_asli,
      bagian: asli.bagian || "Reading",
      instruksi: asli.instruksi || "",
      teks_soal: asli.teks_soal || "",
      gambar_url: asli.gambar_soal ? (mediaUrls[asli.gambar_soal] || "") : "",
      audio_url: asli.audio_soal ? (mediaUrls[asli.audio_soal] || "") : "",
      mode_opsi: modeOpsi,
      opsi_tampil: opsiAsli,
      opsi_audio_urls: modeOpsi === "audio_opsi" ? opsiAsli.map((p) => mediaUrls[p] || "") : [],
      opsi_gambar_urls: modeOpsi === "gambar" ? opsiAsli.map((p) => mediaUrls[p] || "") : [],
      kunci_benar: kunciAsli
    };
  });

  const bolehKunci = isGuruOnly(); // GURU = true, ADMIN_LPK / ADMIN = false
  reviewState = {
    kode_set: kodeSet,
    soal_list: daftarSoalReview,
    jawaban_siswa: new Array(daftarSoalReview.length).fill(null),
    data_pembahasan: null,
    mode_pembahasan: false,
    is_review_paket_tipe1: true,
    return_view: "view-dashboard",
    boleh_tampil_kunci: bolehKunci,
    tampil_kunci: bolehKunci,
    indexAktif: 0
  };

  document.getElementById("rev-judul-mode").innerText = `REVIEW ${kodeSet} • T1`;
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

  const isReviewPaket = Boolean(reviewState.is_review_paket_tipe1);
  const bolehKunciGuru = isReviewPaket && Boolean(reviewState.boleh_tampil_kunci) && isGuruOnly();
  const tampilKunci = isReviewPaket
    ? (bolehKunciGuru && Boolean(reviewState.tampil_kunci))
    : (reviewState.mode_pembahasan && !window.IS_LPK_MODE);

  const btnToggleKunci = document.getElementById("btn-rev-toggle-kunci");
  if (btnToggleKunci) {
    btnToggleKunci.classList.toggle("hidden", !bolehKunciGuru);
    btnToggleKunci.innerText = tampilKunci ? "Sembunyikan Kunci" : "Tampilkan Kunci";
  }

  const banner = document.getElementById("rev-status-banner");
  if (isReviewPaket) {
    if (bolehKunciGuru && tampilKunci) {
      banner.className = "alert alert-success";
      banner.innerText = s.kunci_benar >= 0
        ? `Mode Review Guru (${s.bagian}) • Kunci Benar: Pilihan ${s.kunci_benar + 1}`
        : `Mode Review Guru (${s.bagian}) • Kunci belum tersedia`;
    } else if (bolehKunciGuru) {
      banner.className = "alert alert-warning";
      banner.innerText = `Mode Review Guru (${s.bagian}) • Kunci disembunyikan`;
    } else {
      banner.className = "alert alert-warning";
      banner.innerText = `Mode Review Admin (${s.bagian}) • Kunci jawaban disembunyikan`;
    }
  } else if (jwbSiswa === null) {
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

  if (s.mode_opsi === "gambar") {
    opsiContainer.className = "opsi-grid-gambar";
    s.opsi_gambar_urls.forEach((imgUrl, i) => {
      const card = document.createElement("div");
      card.className = "opsi-card-img";
      if (!isReviewPaket && i === jwbSiswa) card.classList.add(isBenar ? "opsi-correct" : "opsi-wrong");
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
      if (!isReviewPaket && i === jwbSiswa) row.classList.add(isBenar ? "opsi-correct" : "opsi-wrong");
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
      if (!isReviewPaket && i === jwbSiswa) div.classList.add(isBenar ? "opsi-correct" : "opsi-wrong");
      if (tampilKunci && i === s.kunci_benar) div.classList.add("opsi-correct");

      div.innerHTML = `<span class="opsi-num">${i + 1}</span><span>${teksOpsi}</span>`;
      opsiContainer.appendChild(div);
    });
  }

  const boxPembahasan = document.getElementById("rev-pembahasan-box");
  if (!isReviewPaket && reviewState.mode_pembahasan && !window.IS_LPK_MODE && reviewState.data_pembahasan) {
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
  mulaiPollingNotifikasiGuru();
  muatDataLaporan();
}

/* =========================================================
   MODUL 7A: NOTIFIKASI REAL-TIME PELANGGARAN (AKUN GURU/ADMIN)
   ========================================================= */
function mulaiPollingNotifikasiGuru() {
  if (!isGuruOrAdmin()) return;
  hentikanPollingNotifikasiGuru();
  cekNotifikasiPelanggaranGuru(false);
  notifPollTimer = setInterval(() => {
    if (!currentUser || !isGuruOrAdmin()) {
      hentikanPollingNotifikasiGuru();
      return;
    }
    if (document.hidden) return;
    if (examState && !examState.selesai) return;
    cekNotifikasiPelanggaranGuru(false);
  }, KONFIG_PELANGGARAN.interval_poll_notif_ms);
}

function hentikanPollingNotifikasiGuru() {
  if (notifPollTimer) {
    clearInterval(notifPollTimer);
    notifPollTimer = null;
  }
}

function bersihkanUiNotifikasiGuru() {
  notifPelanggaranCache = [];
  notifFirstLoadDone = false;
  updateBadgeNotif(0);
  const btnDash = document.getElementById("btn-notif-dash");
  if (btnDash) btnDash.classList.add("hidden");
  const toastWrap = document.getElementById("toast-notif-container");
  if (toastWrap) toastWrap.innerHTML = "";
  const modalNotif = document.getElementById("modal-notif-pelanggaran");
  if (modalNotif) modalNotif.classList.add("hidden");
}

function updateBadgeNotif(jumlahUnread) {
  const n = Math.max(0, Number(jumlahUnread) || 0);
  const label = n > 99 ? "99+" : String(n);
  ["badge-notif-dash", "badge-notif-lap"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerText = label;
    el.classList.toggle("hidden", n <= 0);
  });
}

function mainkanBeepNotif(isBerat) {
  if (!KONFIG_PELANGGARAN.suara_notif_guru) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const jumlahNada = isBerat ? 3 : 2;
    const freq = isBerat ? 880 : 660;
    for (let i = 0; i < jumlahNada; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const tStart = ctx.currentTime + i * 0.16;
      osc.start(tStart);
      osc.stop(tStart + 0.11);
    }
    setTimeout(() => {
      if (ctx.close) ctx.close().catch(() => {});
    }, 1000);
  } catch (e) {}
}

function tampilkanToastPelanggaran(ev) {
  const container = document.getElementById("toast-notif-container");
  if (!container || !ev) return;

  const ke = Number(ev.pelanggaran_ke) || 1;
  const isBerat = ke >= KONFIG_PELANGGARAN.batas_maksimal;
  const toast = document.createElement("div");
  toast.className = `toast-notif ${isBerat ? "toast-danger" : "toast-warn"}`;

  const judul = isBerat
    ? `🚨 Pelanggaran ${ke}/${KONFIG_PELANGGARAN.batas_maksimal} — Dihentikan Otomatis`
    : `⚠ Pelanggaran ${ke}/${KONFIG_PELANGGARAN.batas_maksimal}`;

  toast.innerHTML = `
    <div class="toast-top">
      <div class="toast-title">${escapeHtml(judul)}</div>
      <button type="button" class="toast-close" aria-label="Tutup">✕</button>
    </div>
    <div class="toast-body">
      <strong>${escapeHtml(ev.nama_lengkap || ev.username || "-")}</strong> (${escapeHtml(ev.kelas || "-")} • ${escapeHtml(ev.kode_set || "-")})<br>
      ${escapeHtml(ev.jenis_pelanggaran || "-")} — Soal ${escapeHtml(ev.no_soal || "-")}
    </div>
  `;

  const btnClose = toast.querySelector(".toast-close");
  if (btnClose) {
    btnClose.onclick = (e) => {
      e.stopPropagation();
      toast.remove();
    };
  }
  toast.onclick = () => {
    toast.remove();
    bukaModalNotifikasiPelanggaran();
  };

  container.prepend(toast);
  // Batasi maksimal 4 toast aktif agar layar HP tidak tertutup penuh
  while (container.children.length > 4) {
    container.lastElementChild.remove();
  }

  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, isBerat ? 12000 : 8000);
}

async function cekNotifikasiPelanggaranGuru(isManual) {
  if (!currentUser || !isGuruOrAdmin() || isPollingNotif) return;
  isPollingNotif = true;
  const statusEl = document.getElementById("notif-status-sync");

  try {
    const url = `${getApiUrl()}?action=get_notifikasi_pelanggaran&username=${encodeURIComponent(currentUser.username)}`;
    const res = await fetchDenganTimeout(url, { method: "GET", redirect: "follow" }, 12000);
    const data = await res.json();

    if (data.status !== "success" && data.status !== "ok") {
      if (isManual && statusEl) statusEl.innerText = data.message || "Gagal memuat notifikasi.";
      return;
    }

    const daftar = Array.isArray(data.notifikasi) ? data.notifikasi : [];
    notifPelanggaranCache = daftar;

    const toastedSet = ambilSetNotifLokal("toasted");
    const readSet = ambilSetNotifLokal("read");
    const serverMs = Number(data.waktu_server_ms) || Date.now();
    const batasBaruPertamaMs = 30 * 60 * 1000; // 30 menit terakhir saat login pertama

    const belumDitoast = daftar.filter((ev) => ev.event_id && !toastedSet.has(ev.event_id));
    let adaToastBaru = false;
    let adaBerat = false;

    if (belumDitoast.length > 0) {
      const targetToast = !notifFirstLoadDone
        ? belumDitoast.filter((ev) => ev.waktu_ms > 0 && (serverMs - ev.waktu_ms) <= batasBaruPertamaMs)
        : belumDitoast;

      // Urutkan kronologis lama -> baru agar toast muncul berurutan 1, 2, 3
      const urut = [...targetToast].reverse();
      if (urut.length > 3 && !notifFirstLoadDone) {
        tampilkanToastPelanggaran({
          pelanggaran_ke: urut.some((x) => (Number(x.pelanggaran_ke) || 0) >= 3) ? 3 : 1,
          nama_lengkap: `${urut.length} pelanggaran baru terdeteksi`,
          kelas: "Lihat daftar",
          kode_set: "Notifikasi",
          jenis_pelanggaran: "Ketuk untuk membuka riwayat pelanggaran terbaru.",
          no_soal: "-"
        });
        adaToastBaru = true;
        adaBerat = urut.some((x) => (Number(x.pelanggaran_ke) || 0) >= 3);
      } else {
        urut.forEach((ev) => {
          tampilkanToastPelanggaran(ev);
          adaToastBaru = true;
          if ((Number(ev.pelanggaran_ke) || 0) >= KONFIG_PELANGGARAN.batas_maksimal) adaBerat = true;
        });
      }

      belumDitoast.forEach((ev) => toastedSet.add(ev.event_id));
      simpanSetNotifLokal("toasted", toastedSet);
      if (adaToastBaru) mainkanBeepNotif(adaBerat);
    }

    notifFirstLoadDone = true;

    const unreadCount = daftar.filter((ev) => ev.event_id && !readSet.has(ev.event_id)).length;
    updateBadgeNotif(unreadCount);

    if (statusEl) {
      const jam = formatWibSekarang(new Date()).slice(11, 19);
      statusEl.innerText = `Terakhir diperbarui: ${jam} WIB (otomatis tiap 15 dtk)`;
    }

    const modalNotif = document.getElementById("modal-notif-pelanggaran");
    if (modalNotif && !modalNotif.classList.contains("hidden")) {
      renderDaftarNotifikasiPelanggaran();
    }
  } catch (e) {
    if (isManual && statusEl) statusEl.innerText = "Gagal terhubung ke server.";
  } finally {
    isPollingNotif = false;
  }
}

function bukaModalNotifikasiPelanggaran() {
  if (!isGuruOrAdmin()) return;
  const modal = document.getElementById("modal-notif-pelanggaran");
  if (!modal) return;
  renderDaftarNotifikasiPelanggaran();
  modal.classList.remove("hidden");
  cekNotifikasiPelanggaranGuru(true);
}

function renderDaftarNotifikasiPelanggaran() {
  const container = document.getElementById("notif-list-container");
  if (!container) return;

  if (!notifPelanggaranCache.length) {
    container.innerHTML = `<div class="sub-text text-center" style="padding:18px;">Belum ada pelanggaran tercatat untuk kelas Anda.</div>`;
    return;
  }

  const readSet = ambilSetNotifLokal("read");
  container.innerHTML = notifPelanggaranCache.map((ev) => {
    const ke = Number(ev.pelanggaran_ke) || 1;
    const isBerat = ke >= KONFIG_PELANGGARAN.batas_maksimal;
    const isUnread = ev.event_id && !readSet.has(ev.event_id);
    return `
      <div class="notif-item ${isBerat ? "notif-item-danger" : "notif-item-warn"} ${isUnread ? "notif-item-unread" : ""}">
        <div class="notif-head">
          <strong>${escapeHtml(ev.nama_lengkap || ev.username || "-")}</strong>
          <span class="badge ${isBerat ? "badge-pel-danger" : "badge-pel-warn"}">P${ke}/${KONFIG_PELANGGARAN.batas_maksimal}</span>
        </div>
        <div><strong>Jenis:</strong> ${escapeHtml(ev.jenis_pelanggaran || "-")}</div>
        <div><strong>Sanksi:</strong> ${escapeHtml(ev.sanksi || "-")}</div>
        <div class="notif-meta">
          ${escapeHtml(ev.kelas || "-")} • ${escapeHtml(ev.kode_set || "-")} • Soal ${escapeHtml(ev.no_soal || "-")} • Sisa ${escapeHtml(ev.sisa_waktu || "-")} • ${escapeHtml(ev.waktu_kejadian || "-")}
        </div>
      </div>
    `;
  }).join("");
}

function tandaiSemuaNotifDibaca() {
  const readSet = ambilSetNotifLokal("read");
  notifPelanggaranCache.forEach((ev) => {
    if (ev.event_id) readSet.add(ev.event_id);
  });
  simpanSetNotifLokal("read", readSet);
  updateBadgeNotif(0);
  renderDaftarNotifikasiPelanggaran();
}

function parseSkor(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined) return 0;
  const cleaned = String(val).trim().replace(",", ".");
  if (!cleaned) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function isBarisLulus(row) {
  if (row && row.status_lulus) {
    const st = String(row.status_lulus).trim().toUpperCase();
    if (st === "LULUS") return true;
    if (st === "TIDAK LULUS" || st === "BELUM LULUS") return false;
  }
  return parseSkor(row ? row.total_skor : 0) >= 80;
}

async function muatDataLaporan() {
  if (!currentUser || !isGuruOrAdmin()) return;
  const errBox = document.getElementById("lap-error");
  const container = document.getElementById("lap-list-container");
  const selKelas = document.getElementById("filter-lap-kelas");
  const selPaket = document.getElementById("filter-lap-paket");
  const btnRefreshLap = document.getElementById("btn-refresh-laporan");

  errBox.classList.add("hidden");
  container.innerHTML = `<div class="loading-box">Memuat data rekap nilai dari server...</div>`;
  if (btnRefreshLap) btnRefreshLap.disabled = true;

  const reqKelas = selKelas ? selKelas.value : "ALL";
  const reqSet = selPaket ? selPaket.value : "ALL";

  try {
    const url = `${getApiUrl()}?action=get_laporan&username=${encodeURIComponent(currentUser.username)}&kelas=${encodeURIComponent(reqKelas)}&kode_set=${encodeURIComponent(reqSet)}`;
    const res = await fetch(url);
    const data = await res.json();

    if (data.status !== "success" && data.status !== "ok") {
      throw new Error(data.message || "Gagal mengambil data laporan.");
    }

    // Perbarui opsi dropdown filter tanpa duplikasi ALL dan tanpa menghilangkan pilihan aktif
    if (selKelas && Array.isArray(data.daftar_kelas)) {
      const prevK = selKelas.value;
      const kelasUnik = [...new Set(
        data.daftar_kelas
          .map((k) => String(k || "").trim())
          .filter((k) => k && k.toUpperCase() !== "ALL")
      )];
      selKelas.innerHTML = `<option value="ALL">Semua Kelas</option>`;
      kelasUnik.forEach((k) => {
        const opt = document.createElement("option");
        opt.value = k;
        opt.innerText = k;
        selKelas.appendChild(opt);
      });
      if (kelasUnik.includes(prevK) || prevK === "ALL") selKelas.value = prevK;
    }

    if (selPaket && Array.isArray(data.daftar_paket)) {
      const prevP = selPaket.value;
      const paketUnik = [...new Set(
        data.daftar_paket
          .map((p) => String(p || "").trim())
          .filter((p) => p && p.toUpperCase() !== "ALL")
      )];
      selPaket.innerHTML = `<option value="ALL">Semua Paket</option>`;
      paketUnik.forEach((p) => {
        const opt = document.createElement("option");
        opt.value = p;
        opt.innerText = p;
        selPaket.appendChild(opt);
      });
      if (paketUnik.includes(prevP) || prevP === "ALL") selPaket.value = prevP;
    }

    const rows = Array.isArray(data.laporan)
      ? data.laporan
      : (Array.isArray(data.data) ? data.data : []);
    laporanDataCache = rows;

    // Hitung statistik ringkas (aman terhadap format desimal koma seperti "22,5")
    const totalUjian = rows.length;
    const sumSkor = rows.reduce((acc, r) => acc + parseSkor(r.total_skor), 0);
    const rata = totalUjian > 0 ? (Math.round((sumSkor / totalUjian) * 10) / 10) : 0;
    const lulus = rows.filter((r) => isBarisLulus(r)).length;
    const jmlDenganPelanggaran = rows.filter((r) => (Number(r.jumlah_pelanggaran) || 0) > 0).length;

    document.getElementById("lap-stat-total").innerText = totalUjian;
    document.getElementById("lap-stat-rata").innerText = rata;
    document.getElementById("lap-stat-lulus").innerText = lulus;
    const statPelEl = document.getElementById("lap-stat-pelanggaran");
    if (statPelEl) statPelEl.innerText = jmlDenganPelanggaran;

    if (rows.length === 0) {
      container.innerHTML = `<div class="card text-center">Belum ada data nilai untuk filter ini.</div>`;
      return;
    }

    const tableHtml = rows.map((r, idx) => {
      const isLulus = isBarisLulus(r);
      const isDiskual = String(r.status_lulus || "").trim().toUpperCase() === "DISKUALIFIKASI";
      const adaDetail = r.detail_jawaban && r.detail_jawaban.toString().trim() !== "";
      const skorR = parseSkor(r.skor_reading);
      const skorL = parseSkor(r.skor_listening);
      const skorTotal = parseSkor(r.total_skor);
      const jmlPel = Number(r.jumlah_pelanggaran) || 0;
      const jenisPel = r.jenis_pelanggaran || (jmlPel > 0 ? "Meninggalkan layar / pindah aplikasi" : "Tidak ada");
      const sanksiText = r.sanksi || hitungLabelSanksi(jmlPel, r.alasan_selesai || "");
      const badgePelClass = jmlPel >= KONFIG_PELANGGARAN.batas_maksimal
        ? "badge-pel-danger"
        : (jmlPel > 0 ? "badge-pel-warn" : "badge-pel-ok");
      const labelBadgeStatus = isDiskual ? "DISKUAL" : (isLulus ? "LULUS" : "BELUM");
      const pelCellHtml = jmlPel > 0
        ? `<span class="badge ${badgePelClass}">${jmlPel}x • ${escapeHtml(sanksiText)}</span><span class="pel-detail-text">${escapeHtml(jenisPel)}</span>`
        : `<span class="badge badge-pel-ok">Aman</span>`;

      return `
        <tr>
          <td>
            <strong>${escapeHtml(r.nama_lengkap || "-")}</strong><br>
            <span class="sub-text" style="font-size:11px;">${escapeHtml(r.username || "-")} • ${escapeHtml(r.kelas || "-")}</span>
          </td>
          <td>${escapeHtml(r.kode_set || "-")}</td>
          <td class="text-center"><span class="badge badge-read">T${escapeHtml(r.tipe_soal)}</span></td>
          <td class="text-center">${skorR} / ${skorL}</td>
          <td class="text-center">
            <strong>${skorTotal}</strong><br>
            <span class="badge ${isLulus && !isDiskual ? "badge-lulus-sm" : "badge-gagal-sm"}">${labelBadgeStatus}</span>
          </td>
          <td>${pelCellHtml}</td>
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
                <th>Pelanggaran &amp; Sanksi</th>
                <th class="text-center">Jawaban</th>
              </tr>
            </thead>
            <tbody>${tableHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  } catch (err) {
    laporanDataCache = [];
    document.getElementById("lap-stat-total").innerText = "0";
    document.getElementById("lap-stat-rata").innerText = "0";
    document.getElementById("lap-stat-lulus").innerText = "0";
    const statPelEl = document.getElementById("lap-stat-pelanggaran");
    if (statPelEl) statPelEl.innerText = "0";
    errBox.innerText = err.message;
    errBox.classList.remove("hidden");
    container.innerHTML = "";
  } finally {
    if (btnRefreshLap) btnRefreshLap.disabled = false;
  }
}

function bukaModalDetailJawaban(idx) {
  const row = laporanDataCache[idx];
  if (!row) return;

  const waktu = row.waktu_selesai || row.waktu || "-";
  const skorTotal = parseSkor(row.total_skor);
  document.getElementById("detail-jwb-title").innerText = `${row.nama_lengkap || "-"} (${row.kode_set || "-"})`;
  document.getElementById("detail-jwb-meta").innerText =
    `ID: ${row.username || "-"} • Kelas: ${row.kelas || "-"} • Tipe Soal: ${row.tipe_soal || "-"} • Skor: ${skorTotal} (${waktu})`;

  const pelBox = document.getElementById("detail-jwb-pelanggaran");
  if (pelBox) {
    const jmlPel = Number(row.jumlah_pelanggaran) || 0;
    const jenisPel = row.jenis_pelanggaran || (jmlPel > 0 ? "Meninggalkan layar / pindah aplikasi" : "Tidak ada");
    const sanksiText = row.sanksi || hitungLabelSanksi(jmlPel, row.alasan_selesai || "");
    const alasanSelesai = row.alasan_selesai || "NORMAL";
    if (jmlPel > 0) {
      const isBerat = jmlPel >= KONFIG_PELANGGARAN.batas_maksimal || alasanSelesai === "PELANGGARAN_3X";
      pelBox.className = `alert ${isBerat ? "alert-danger" : "alert-warning"}`;
      pelBox.innerHTML =
        `<div><strong>Pelanggaran: ${jmlPel}x — Sanksi: ${escapeHtml(sanksiText)}</strong></div>` +
        `<div style="font-size:12px; font-weight:500; margin-top:4px;">Jenis: ${escapeHtml(jenisPel)}</div>` +
        `<div style="font-size:11px; margin-top:2px;">Alasan Selesai: ${escapeHtml(alasanSelesai)}</div>`;
      pelBox.classList.remove("hidden");
    } else if (alasanSelesai === "WAKTU_HABIS") {
      pelBox.className = "alert alert-warning";
      pelBox.innerText = "Pelanggaran: 0 • Alasan Selesai: WAKTU_HABIS";
      pelBox.classList.remove("hidden");
    } else {
      pelBox.classList.add("hidden");
      pelBox.innerText = "";
    }
  }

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
  const selKelas = document.getElementById("filter-lap-kelas");
  const selPaket = document.getElementById("filter-lap-paket");
  const chkDetail = document.getElementById("chk-sertakan-detail");
  const filterK = selKelas ? selKelas.value : "ALL";
  const filterP = selPaket ? selPaket.value : "ALL";
  const sertakanDetail = chkDetail ? chkDetail.checked : false;
  const roleUpper = (currentUser && currentUser.role ? currentUser.role : "").toString().trim().toUpperCase();
  const roleTitle = roleUpper === "ADMIN_LPK"
    ? "LAPORAN REKAP NILAI ADMIN LPK"
    : (roleUpper === "ADMIN" ? "LAPORAN REKAP NILAI ADMIN" : "LAPORAN REKAP NILAI KELAS (GURU)");
  const tglCetak = new Date().toLocaleString("id-ID");

  const rowsHtml = laporanDataCache.map((r, i) => {
    const isDiskual = String(r.status_lulus || "").trim().toUpperCase() === "DISKUALIFIKASI";
    const status = isDiskual ? "DISKUALIFIKASI" : (isBarisLulus(r) ? "LULUS" : "BELUM LULUS");
    const waktu = r.waktu_selesai || r.waktu || "-";
    const skorR = parseSkor(r.skor_reading);
    const skorL = parseSkor(r.skor_listening);
    const skorTotal = parseSkor(r.total_skor);
    const jmlPel = Number(r.jumlah_pelanggaran) || 0;
    const sanksiText = r.sanksi || hitungLabelSanksi(jmlPel, r.alasan_selesai || "");
    const jenisPel = r.jenis_pelanggaran || (jmlPel > 0 ? "Meninggalkan layar / pindah aplikasi" : "Tidak ada");
    const alasanSelesai = r.alasan_selesai || "NORMAL";
    const pelRingkas = jmlPel > 0 ? `${jmlPel}x - ${sanksiText}` : "0 - Tidak ada";

    let html = `
      <tr>
        <td style="text-align:center;">${i + 1}</td>
        <td>${escapeHtml(waktu)}</td>
        <td><strong>${escapeHtml(r.nama_lengkap || "-")}</strong><br><small>${escapeHtml(r.username || "-")}</small></td>
        <td>${escapeHtml(r.kelas || "-")}</td>
        <td>${escapeHtml(r.kode_set || "-")}</td>
        <td style="text-align:center;">Tipe ${escapeHtml(r.tipe_soal)}</td>
        <td style="text-align:center;">${skorR}</td>
        <td style="text-align:center;">${skorL}</td>
        <td style="text-align:center;"><strong>${skorTotal}</strong></td>
        <td style="text-align:center;">${status}</td>
        <td>${escapeHtml(pelRingkas)}</td>
      </tr>
    `;
    if (jmlPel > 0) {
      html += `
        <tr class="print-detail-row">
          <td colspan="11"><strong>Jenis Pelanggaran:</strong> ${escapeHtml(jenisPel)} | <strong>Alasan Selesai:</strong> ${escapeHtml(alasanSelesai)}</td>
        </tr>
      `;
    }
    if (sertakanDetail && r.detail_jawaban) {
      html += `
        <tr class="print-detail-row">
          <td colspan="11"><strong>Detail Jawaban (Tipe ${escapeHtml(r.tipe_soal)}):</strong> ${escapeHtml(r.detail_jawaban)}</td>
        </tr>
      `;
    }
    return html;
  }).join("");

  return `
    <div class="print-header">
      <h1>${roleTitle}</h1>
      <div class="print-meta">
        Pencetak: <strong>${escapeHtml(currentUser ? currentUser.nama_lengkap : "-")}</strong> (${escapeHtml(currentUser ? currentUser.role : "-")}) |
        Filter Kelas: <strong>${escapeHtml(filterK)}</strong> |
        Filter Paket: <strong>${escapeHtml(filterP)}</strong> |
        Dicetak: ${escapeHtml(tglCetak)}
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
          <th>Pelanggaran / Sanksi</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function cetakLaporanPDF() {
  if (!currentUser || !laporanDataCache.length) {
    tampilkanModalAlert("Info", "Tidak ada data laporan untuk dicetak atau diunduh ke PDF.");
    return;
  }
  const printArea = document.getElementById("print-area");
  if (!printArea) return;
  printArea.innerHTML = bangunHtmlLaporanCetak();
  window.print();
}

/* =========================================================
   MODUL 8: CETAK / UNDUH SOAL TIPE 1 (STANDAR) KE PDF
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

function tungguGambarSiap(container, timeoutMs = 2500) {
  if (!container) return Promise.resolve();
  const imgs = Array.from(container.querySelectorAll("img"));
  if (!imgs.length) return Promise.resolve();

  const waitAll = Promise.all(imgs.map((img) => {
    if (img.complete) return Promise.resolve();
    return new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
    });
  }));

  const timeout = new Promise((resolve) => setTimeout(resolve, timeoutMs));
  return Promise.race([waitAll, timeout]);
}

async function cetakSoalTipe1(kodeSet, btnTrigger) {
  if (!currentUser || !isGuruOrAdmin()) return;
  const labelAwal = btnTrigger ? btnTrigger.innerText : "";
  if (btnTrigger) {
    if (btnTrigger.disabled) return;
    btnTrigger.disabled = true;
    btnTrigger.innerText = "⏳ Menyiapkan PDF...";
  }

  try {
    const paket = await UBTStorage.ambilPaket(kodeSet);
    if (!paket || !paket.soal_json) {
      tampilkanModalAlert("Info", `Paket ${kodeSet} belum tersedia di penyimpanan lokal.`);
      return;
    }

    const soalJson = paket.soal_json;
    const mediaBlobs = paket.media_blobs || {};
    const daftarSoalRaw = Array.isArray(soalJson.daftar_soal) ? soalJson.daftar_soal : [];
    const mapSoal = {};
    daftarSoalRaw.forEach((s) => {
      if (s && s.id_asli !== undefined) mapSoal[s.id_asli] = s;
    });

    const urutanRaw = (soalJson.peta_tipe && Array.isArray(soalJson.peta_tipe["1"]))
      ? soalJson.peta_tipe["1"]
      : daftarSoalRaw.map((s) => s.id_asli);
    const urutanTipe1 = urutanRaw.filter((idAsli) => Boolean(mapSoal[idAsli]));

    if (!urutanTipe1.length) {
      tampilkanModalAlert("Info", `Data soal pada paket ${kodeSet} kosong atau tidak valid.`);
      return;
    }

    const simbolAngka = ["①", "②", "③", "④"];
    let itemsHtml = "";

    for (let i = 0; i < urutanTipe1.length; i++) {
      const s = mapSoal[urutanTipe1[i]];
      const opsiList = Array.isArray(s.opsi) ? s.opsi : [];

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
        for (let o = 0; o < opsiList.length; o++) {
          const pathImg = opsiList[o];
          const dataUrl = (pathImg && mediaBlobs[pathImg]) ? await blobKeDataUrl(mediaBlobs[pathImg]) : "";
          const label = simbolAngka[o] || `${o + 1}.`;
          cells.push(`<div><strong>${label}</strong>${dataUrl ? `<img src="${dataUrl}" alt="Opsi ${o + 1}">` : ""}</div>`);
        }
        opsiHtml = `<div class="print-opsi-grid">${cells.join("")}</div>`;
      } else if (s.mode_opsi === "audio_opsi") {
        opsiHtml = `<div class="print-opsi-list">${opsiList.map((p, o) => `<div>${simbolAngka[o] || `${o + 1}.`} [Audio: ${escapeHtml(p)}]</div>`).join("")}</div>`;
      } else {
        opsiHtml = `<div class="print-opsi-list">${opsiList.map((t, o) => `<div>${simbolAngka[o] || `${o + 1}.`} ${t}</div>`).join("")}</div>`;
      }

      itemsHtml += `
        <div class="print-soal-item">
          <div class="print-soal-head">${i + 1}. [${escapeHtml(s.bagian || "Reading")}] ${s.instruksi || ""}</div>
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

    const printArea = document.getElementById("print-area");
    if (!printArea) return;
    printArea.innerHTML = headerHtml;
    await tungguGambarSiap(printArea);
    window.print();
  } catch (err) {
    tampilkanModalAlert("Gagal Menyiapkan PDF", err.message || "Terjadi kesalahan saat memproses soal.");
  } finally {
    if (btnTrigger) {
      btnTrigger.disabled = false;
      btnTrigger.innerText = labelAwal;
    }
  }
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
