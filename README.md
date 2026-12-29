# Webship CLI (`webship`)

**Webship** adalah CLI tool berbasis **Node.js (Zero-Dependency)** untuk memvalidasi, mem-build, mem-preview, men-deploy, dan melakukan rollback website statis maupun hasil build frontend (Vite, Next.js static export, React, Astro, Nuxt, HTML/CSS/JS biasa) langsung dari terminal.

Semua fitur berjalan menggunakan modul bawaan Node.js (`fs`, `http`, `crypto`, `child_process`, `fetch`) tanpa perlu menginstal `node_modules` eksternal.

![Tampilan Preview Webship CLI](./docs/preview.jpg)

---

## Deskripsi Tool

Dalam alur kerja deploy website sehari-hari, sering muncul masalah seperti file rahasia (`.env`, `.git`, `.key`) ikut ter-upload, link aset yang rusak setelah build, konfigurasi target deploy yang berbeda-beda antara staging dan production, atau tidak adanya mekanisme rollback cepat saat rilis bermasalah.

**Webship** menyatukan seluruh alur tersebut dalam satu CLI yang ringkas:

1. **Deteksi Proyek Otomatis (`init`)** — Mengenali `package.json`, script `build`, framework (Vite, Next.js, Astro, CRA, Nuxt, Svelte, atau HTML statis), serta folder output (`dist`, `build`, `out`, `public`, dll.).
2. **Pre-flight Check (`check`)** — Memeriksa keamanan dan kesehatan hasil build sebelum di-upload:
   - Memblokir file sensitif (`.env`, `.env.*`, `.git`, `*.pem`, `*.key`, `id_rsa`, `.npmrc`, `.htpasswd`).
   - Memastikan file entry (`index.html`) tersedia.
   - Mendeteksi referensi aset relatif yang rusak di file HTML (`src="..."`, `href="..."`).
   - Memberi peringatan untuk file atau total bundle berukuran besar.
3. **Preview Server Lokal (`preview`)** — Server HTTP statis bawaan dengan MIME type lengkap, proteksi *path traversal*, dan dukungan mode **SPA fallback** (`--spa`) sebelum deploy ke server asli.
4. **Multi-Target Deploy (`deploy`)** — Mendukung 4 adapter target siap pakai:
   - **`local`**: Deploy ke folder lokal/shared dengan mode *atomic release* (`releases/<id>` + symlink/junction `current`) dan *auto-pruning* rilis lama.
   - **`ssh`**: Upload ke VPS/server Linux via OpenSSH (`ssh` & `scp`), mendukung *atomic symlink release*, custom port/key, *auto-pruning*, serta `remotePostDeploy` (misalnya `sudo systemctl reload nginx`).
   - **`git-branch`**: Deploy bersih ke branch Git (misalnya `gh-pages` untuk **GitHub Pages**) menggunakan repositori sementara terisolasi tanpa mengotori working tree utama, lengkap dengan opsi `.nojekyll` dan `CNAME`.
   - **`netlify`**: Deploy langsung ke **Netlify REST API** menggunakan metode *File Digest* (SHA-1 manifest + upload hanya file yang berubah/dibutuhkan).
5. **Riwayat & Rollback (`history` & `rollback`)** — Mencatat setiap rilis di `.webship/history.json` lengkap dengan status, commit Git, jumlah file, ukuran total, dan lokasi target, serta mendukung rollback instan untuk target `local` dan `ssh` (mode atomic).
6. **Diagnostik Lingkungan (`doctor`)** — Mengecek ketersediaan `node`, `git`, `ssh`, `scp`, validitas `webship.config.json`, serta variabel environment (`${VAR}`) yang belum terisi.

---

## Prasyarat

- **Node.js `>= 20.0.0`** (diuji pada Node.js v24)
- **Git** (opsional, diperlukan untuk target `git-branch` dan pencatatan info commit)
- **OpenSSH (`ssh` & `scp`)** (opsional, diperlukan untuk target `ssh`)

---

## Instalasi & Menjalankan

### 1. Jalankan langsung dari folder proyek ini

```bash
node ./bin/webship.js --help
```

### 2. Pasang secara global lewat `npm link` (opsional)

Jalankan perintah berikut di direktori root proyek ini agar perintah `webship` bisa dipanggil dari folder proyek website mana saja:

```bash
npm link
webship --version
```

---

## Quick Start

Sebagai contoh cepat, repositori ini menyertakan website demo di `examples/demo-site/`.

1. **Inisialisasi konfigurasi**
   ```bash
   node ./bin/webship.js init --yes --dir examples/demo-site --target local
   ```
   Perintah ini akan membuat file `webship.config.json`.

2. **Jalankan pengecekan pre-flight**
   ```bash
   node ./bin/webship.js check
   ```

3. **Preview website di browser lokal**
   ```bash
   node ./bin/webship.js preview --port 4173
   ```
   Lalu buka `http://127.0.0.1:4173`.

4. **Simulasi deploy (`--dry-run`) lalu deploy sungguhan**
   ```bash
   node ./bin/webship.js deploy --dry-run
   node ./bin/webship.js deploy -m "Rilis pertama"
   ```

5. **Lihat riwayat deploy atau rollback**
   ```bash
   node ./bin/webship.js history
   node ./bin/webship.js rollback
   ```

---

## Referensi Perintah CLI

| Perintah | Deskripsi |
| --- | --- |
| `webship init` | Membuat `webship.config.json` (interaktif atau otomatis dengan `--yes`). |
| `webship check` | Memeriksa folder hasil build (`index.html`, file sensitif, link rusak, ukuran aset). |
| `webship build` | Menjalankan `buildCommand` dari konfigurasi. |
| `webship preview` | Menjalankan HTTP preview server lokal untuk memverifikasi hasil build. |
| `webship deploy` | Menjalankan pipeline lengkap: build -> check -> preDeploy -> upload -> postDeploy -> catat history. |
| `webship history` | Menampilkan riwayat deployment dari `.webship/history.json`. |
| `webship rollback` | Mengembalikan rilis aktif ke versi sebelumnya (untuk target `local` / `ssh` atomic). |
| `webship doctor` | Memeriksa kesiapan tool sistem, validitas config, dan environment variable. |
| `webship help` | Menampilkan bantuan dan daftar opsi CLI. |

### Opsi / Flag Umum

- `-e, --env <nama>` — Memilih environment dari `environments` di `webship.config.json` (mis. `staging`, `production`).
- `-c, --config <path>` — Path file konfigurasi kustom (default: `webship.config.json`).
- `-d, --dir <path>` — Override folder output build.
- `-t, --target <tipe>` — Target untuk `init`: `local`, `ssh`, `git-branch`, atau `netlify`.
- `-p, --port <angka>` — Port server untuk `preview` (default: `4173`).
- `--host <alamat>` — Host binding untuk `preview` (default: `127.0.0.1`).
- `--spa` — Mengaktifkan fallback `index.html` untuk routing Single Page Application.
- `--dry-run` — Simulasi proses build/deploy/rollback tanpa mengubah file atau server tujuan.
- `--skip-build` — Melewati tahap `buildCommand` saat `deploy`.
- `--skip-check` — Melewati tahap pre-flight check saat `deploy`.
- `--allow-sensitive` — Mengubah blokir file sensitif menjadi peringatan saja.
- `--strict` — Menganggap seluruh warning di `check` sebagai error.
- `-m, --message <teks>` — Catatan rilis atau pesan commit Git.
- `--to <releaseId>` — Menentukan ID rilis tujuan saat `rollback`.
- `--limit <n>` — Jumlah baris riwayat di `history` (default: `10`).
- `--json` — Output `history` dalam format JSON.
- `-y, --yes` — Melewati prompt interaktif pada `init`.
- `-f, --force` — Menimpa `webship.config.json` yang sudah ada saat `init`.

---

## Contoh Konfigurasi `webship.config.json`

Anda bisa mendefinisikan beberapa environment sekaligus (`staging`, `production`, `pages`) dan menyisipkan placeholder `${ENV_VAR}` agar token rahasia tidak tersimpan di file config:

```json
{
  "name": "my-website",
  "outputDir": "dist",
  "buildCommand": "npm run build",
  "entryFile": "index.html",
  "spa": true,
  "checks": {
    "maxFileSizeMb": 5,
    "maxTotalSizeMb": 50,
    "checkBrokenLinks": true,
    "blockSensitiveFiles": true
  },
  "defaultEnv": "production",
  "environments": {
    "staging": {
      "target": "local",
      "destDir": "./.deploy-preview",
      "atomic": true,
      "keepReleases": 3
    },
    "production": {
      "target": "ssh",
      "host": "198.51.100.10",
      "user": "deploy",
      "port": 22,
      "keyPath": "~/.ssh/id_ed25519",
      "remoteDir": "/var/www/my-website",
      "atomic": true,
      "keepReleases": 5,
      "remotePostDeploy": "sudo systemctl reload nginx"
    },
    "pages": {
      "target": "git-branch",
      "remote": "origin",
      "branch": "gh-pages",
      "keepHistory": false,
      "nojekyll": true,
      "cname": "www.example.com"
    },
    "netlify": {
      "target": "netlify",
      "siteId": "${NETLIFY_SITE_ID}",
      "token": "${NETLIFY_AUTH_TOKEN}",
      "draft": false
    }
  }
}
```

### Struktur Direktori Target Atomic (`local` dan `ssh`)

Saat `"atomic": true`, Webship menyimpan rilis terpisah agar perpindahan versi berlangsung instan tanpa downtime:

```text
<destDir atau remoteDir>/
├── current -> releases/20261229-121500123-a3f9   (symlink / Windows junction)
└── releases/
    ├── 20261229-121500123-a3f9/
    └── 20261229-120000100-9c12/
```

Arahkan web server (Nginx/Apache/Caddy) ke folder `current` tersebut.

---

## Struktur Proyek

```text
.
├── bin/
│   └── webship.js              # Entrypoint executable CLI
├── src/
│   ├── cli.js                  # Parser argumen & router perintah CLI
│   ├── config.js               # Loader, validator, interpolasi env, deteksi framework
│   ├── checker.js              # Pre-flight audit sebelum deploy
│   ├── preview.js              # Server HTTP statis lokal (MIME + SPA fallback)
│   ├── history.js              # Pencatat riwayat deploy (.webship/history.json)
│   ├── runner.js               # Eksekutor command build, binary, dan metadata Git
│   ├── fs-utils.js             # Utilitas file, SHA-1, path safety, quoting POSIX
│   ├── logger.js               # Output terminal berwarna & formatter ukuran/durasi
│   └── adapters/
│       ├── index.js            # Registry adapter
│       ├── local.js            # Adapter folder lokal + atomic release/rollback
│       ├── ssh.js              # Adapter OpenSSH (ssh/scp) + atomic release/rollback
│       ├── git-branch.js       # Adapter push ke branch Git (GitHub Pages)
│       └── netlify.js          # Adapter Netlify File-Digest REST API
├── docs/
│   └── preview.jpg             # Screenshot preview & struktur proyek
├── examples/
│   └── demo-site/              # Contoh website statis siap uji
└── test/                       # Unit & integration test (node:test)
```

---

## Menjalankan Pengujian

Proyek ini dilengkapi automated test menggunakan `node:test` bawaan Node.js:

```bash
npm test
```

## Lisensi

MIT
