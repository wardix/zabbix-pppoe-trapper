import * as net from "node:net";

/**
 * INTERFACES
 */
interface MikroTikDevice {
  zabbixHost: string;
  url: string;
  user: string;
  pass: string;
}

interface ZabbixData {
  host: string;
  key: string;
  value: string;
}

/**
 * GLOBAL CONFIGURATION
 */
const ZABBIX_SERVER = process.env.ZABBIX_SERVER || "127.0.0.1";
const ZABBIX_PORT = parseInt(process.env.ZABBIX_PORT || "10051");
const LLD_KEY = process.env.LLD_KEY || "pppoe.discovery";
const SLEEP_MS = parseInt(process.env.SLEEP_MS || "60000");
const DEVICES_FILE = "devices.json";

/**
 * STATE TRACKING
 * Menyimpan daftar interface yang aktif pada siklus sebelumnya untuk mendeteksi disconnect.
 * Format: Map<zabbixHost, Set<interfaceName>>
 */
const activeInterfacesState = new Map<string, Set<string>>();

/**
 * Zabbix Sender Protocol Implementation
 */
async function sendToZabbix(dataItems: ZabbixData[]): Promise<any> {
  if (dataItems.length === 0) return { info: "No data to send" };

  const payload = {
    request: "sender data",
    data: dataItems
  };

  return new Promise((resolve, reject) => {
    const client = new net.Socket();
    const data = Buffer.from(JSON.stringify(payload));
    
    const header = Buffer.from("ZBXD\x01");
    const len = Buffer.alloc(8);
    len.writeUInt32LE(data.length, 0);
    
    const buffer = Buffer.concat([header, len, data]);

    const timeout = setTimeout(() => {
      client.destroy();
      reject(new Error("Zabbix connection timeout"));
    }, 10000);

    client.connect(ZABBIX_PORT, ZABBIX_SERVER, () => {
      client.write(buffer);
    });

    client.on("data", (response) => {
      clearTimeout(timeout);
      const resData = response.subarray(13).toString();
      try {
        resolve(JSON.parse(resData));
      } catch (e) {
        resolve(resData);
      }
      client.destroy();
    });

    client.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

/**
 * Fetch and process data for a single device
 */
async function processDevice(device: MikroTikDevice) {
  try {
    const auth = btoa(`${device.user}:${device.pass}`);
    const response = await fetch(device.url, {
      headers: { "Authorization": `Basic ${auth}` },
      signal: AbortSignal.timeout(15000) // 15s timeout
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const interfaces = await response.json() as any[];
    
    // Generate LLD Data
    const discoveryData = interfaces.map(iface => ({ "{#PPPOE_USER}": iface.name }));
    const lldItem: ZabbixData = {
      host: device.zabbixHost,
      key: LLD_KEY,
      value: JSON.stringify(discoveryData)
    };

    const currentActiveUsers = new Set<string>();
    const trafficItems: ZabbixData[] = [];

    // 1. Generate Traffic Data for ACTIVE users
    for (const iface of interfaces) {
      currentActiveUsers.add(iface.name);
      trafficItems.push({
        host: device.zabbixHost,
        key: `pppoe.rx[${iface.name}]`,
        value: iface["rx-byte"].toString()
      });
      trafficItems.push({
        host: device.zabbixHost,
        key: `pppoe.tx[${iface.name}]`,
        value: iface["tx-byte"].toString()
      });
    }

    // 2. Detect DISCONNECTED users (ada di memori sebelumnya tapi tidak ada sekarang)
    const previousActiveUsers = activeInterfacesState.get(device.zabbixHost) || new Set<string>();
    let disconnectedCount = 0;

    for (const prevUser of previousActiveUsers) {
      if (!currentActiveUsers.has(prevUser)) {
        // User baru saja disconnect, kirim traffic 0 agar grafik turun
        trafficItems.push({
          host: device.zabbixHost,
          key: `pppoe.rx[${prevUser}]`,
          value: "0"
        });
        trafficItems.push({
          host: device.zabbixHost,
          key: `pppoe.tx[${prevUser}]`,
          value: "0"
        });
        disconnectedCount++;
      }
    }

    // 3. Update state untuk siklus berikutnya
    activeInterfacesState.set(device.zabbixHost, currentActiveUsers);

    return { 
      lldItem, 
      trafficItems, 
      count: interfaces.length, 
      disconnectedCount 
    };
  } catch (error) {
    throw new Error(`[${device.zabbixHost}] ${error instanceof Error ? error.message : String(error)}`);
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function main() {
  console.log(`[${new Date().toISOString()}] Starting zabbix-pppoe-trapper (Multi-Target Mode)`);

  while (true) {
    const cycleStartTime = Date.now();
    let devices: MikroTikDevice[] = [];

    try {
      devices = await Bun.file(DEVICES_FILE).json();
    } catch (e) {
      console.error(`Fatal: Gagal membaca atau parse ${DEVICES_FILE}. Pastikan file ada dan format JSON benar.`);
      await sleep(10000);
      continue;
    }

    console.log(`\n--- Memulai siklus untuk ${devices.length} perangkat ---`);

    const results = await Promise.allSettled(devices.map(d => processDevice(d)));

    const allLldData: ZabbixData[] = [];
    const allTrafficData: ZabbixData[] = [];
    let successCount = 0;
    let totalInterfaces = 0;
    let totalDisconnected = 0;

    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        allLldData.push(result.value.lldItem);
        allTrafficData.push(...result.value.trafficItems);
        successCount++;
        totalInterfaces += result.value.count;
        totalDisconnected += result.value.disconnectedCount;
      } else {
        console.error(`Error: ${result.reason}`);
      }
    });

    console.log(`Hasil: ${successCount}/${devices.length} perangkat sukses. Total Online: ${totalInterfaces}, Terdeteksi Disconnect Baru: ${totalDisconnected}`);

    if (allLldData.length > 0) {
      try {
        console.log("Mengirim data ke Zabbix...");
        const lldRes = await sendToZabbix(allLldData);
        const trafficRes = await sendToZabbix(allTrafficData);
        console.log(`Respons Zabbix: Discovery (${lldRes.info || "OK"}), Traffic (${trafficRes.info || "OK"})`);
      } catch (e) {
        console.error("Gagal mengirim data ke Zabbix:", e instanceof Error ? e.message : e);
      }
    }

    const duration = Date.now() - cycleStartTime;
    console.log(`Siklus selesai dalam ${duration}ms. Menunggu ${SLEEP_MS}ms...`);
    await sleep(SLEEP_MS);
  }
}

main();
