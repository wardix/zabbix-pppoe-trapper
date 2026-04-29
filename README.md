# zabbix-pppoe-trapper

Script TypeScript (Bun) untuk mengambil statistik interface PPPoE dari **beberapa** MikroTik REST API secara paralel dan mengirimkannya ke Zabbix menggunakan protokol Zabbix Sender.

## Fitur
- **Multi-Target**: Mendukung banyak MikroTik dalam satu proses.
- **Concurrent Processing**: Mengambil data dari semua MikroTik secara bersamaan.
- **Smart Disconnect Tracking**: Mendeteksi user yang baru saja logout dan mengirimkan traffic `0` ke Zabbix agar grafik tidak membeku.
- **Low-Level Discovery (LLD)**: Otomatis mendeteksi user PPPoE yang sedang online.
- **Traffic Monitoring**: Mengirim data traffic (RX & TX) secara real-time.
- **Native Protocol**: Menggunakan TCP socket langsung ke Zabbix.

## Prasyarat
- [Bun](https://bun.sh/) runtime terinstal.
- MikroTik RouterOS v7.1+ (dengan service `rest` aktif).

## Instalasi

1. **Siapkan konfigurasi global**:
   ```bash
   cp .env.example .env
   ```
2. **Siapkan daftar perangkat**:
   ```bash
   cp devices.json.example devices.json
   ```
3. **Edit file `devices.json`** dan masukkan daftar MikroTik Anda:
   ```json
   [
     {
       "zabbixHost": "MikroTik-Pusat",
       "url": "https://10.0.1.1/rest/interface?type=pppoe-in&.proplist=name,rx-byte,tx-byte",
       "user": "admin",
       "pass": "password"
     }
   ]
   ```

## Konfigurasi Zabbix
Setup ini harus dilakukan di setiap Host Zabbix yang Anda daftarkan di `devices.json`:

1. **Discovery Rule**: Key `pppoe.discovery` (Type: Zabbix trapper).
2. **Item Prototypes**:
   - RX Traffic: Key `pppoe.rx[{#PPPOE_USER}]` (Type: Zabbix trapper).
   - TX Traffic: Key `pppoe.tx[{#PPPOE_USER}]` (Type: Zabbix trapper).

## Cara Menjalankan

### Mode Pengembangan
```bash
bun start
```

### Mode Produksi (via PM2)
```bash
pm2 start "bun start" --name zabbix-pppoe-trapper
```

## Troubleshooting
- Jika satu MikroTik down, script akan melaporkan error untuk perangkat tersebut tetapi tetap melanjutkan proses untuk perangkat lainnya.
- Pastikan `zabbixHost` di `devices.json` sama persis dengan **Host name** di Zabbix.
