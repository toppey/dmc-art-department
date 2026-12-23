# DMC Studio — แผนกศิลปกรรม (Art Department Studio Manager)

Web App บริหารงานจัดทำ จัดซ่อม จัดซื้อ วัสดุอุปกรณ์งานฉากสตูดิโอ ใช้งานได้ฟรี 100% ทั้งบน **Mac / PC Browser** และ **iPhone (Safari / Add to Home Screen)**

---

## วิธี Deploy ฟรี 100%: GitHub Pages + Google Drive (Apps Script)

ระบบจะเก็บข้อมูลโครงการ/งบประมาณ/Timeline/รายจ่าย ใน **Google Sheets** และเก็บไฟล์สำเนาใบเสร็จ + PDF แนบ ในโฟลเดอร์ **Google Drive** ของคุณโดยตรง

### ขั้นตอนที่ 1: ติดตั้งหลังบ้านใน Google Apps Script (ทำครั้งเดียว ~2 นาที)
1. เข้า https://script.google.com (ล็อกอินด้วยบัญชี Google ที่ต้องการเก็บข้อมูล) → กด **โปรเจกต์ใหม่ (New Project)**
2. เปิดไฟล์ [google-apps-script/Code.gs](google-apps-script/Code.gs) → คัดลอกโค้ดทั้งหมดไปวางแทนโค้ดเดิมใน `Code.gs` → กดบันทึก (`Cmd + S`)
3. กดปุ่ม **ทำให้ใช้งานได้ (Deploy)** → **การทำให้ใช้งานได้รายการใหม่ (New deployment)**
4. เลือกประเภท: **เว็บแอป (Web app)**
   - **ดำเนินการในฐานะ (Execute as)**: `ฉัน (Me)`
   - **ผู้มีสิทธิ์เข้าถึง (Who has access)**: `ทุกคน (Anyone)` *(ปลอดภัยเพราะทุกคำสั่งถูกป้องกันด้วยระบบรหัสผ่าน Login ของแอป และไฟล์ใน Google Drive ยังคงเป็นส่วนตัว)*
5. กด **ทำให้ใช้งานได้ (Deploy)** → อนุญาตสิทธิ์เข้าถึง Google Drive & Sheets → คัดลอก **URL ของเว็บแอป** (ลงท้ายด้วย `/exec`)

### ขั้นตอนที่ 2: เชื่อมต่อกับหน้าเว็บ GitHub Pages
1. เปิดลิงก์เว็บ GitHub Pages: `https://toppey.github.io/dmc-art-department/`
2. วางลิงก์ Google Apps Script (`/exec`) ในช่องเชื่อมต่อ *(หรือนำมาวางในไฟล์ `static/js/config.js` และ `docs/js/config.js` แล้ว Push ขึ้น GitHub เพื่อให้ทุกเครื่องเชื่อมต่ออัตโนมัติไม่ต้องกรอกซ้ำ)*
3. ล็อกอินด้วยรหัสผ่านเริ่มต้น: **`dmc2569`** (เปลี่ยนรหัสผ่านได้ทันทีในเมนู **⚙️ ตั้งค่า → เปลี่ยนรหัสผ่านเข้าใช้งาน**)

### ขั้นตอนที่ 3: ย้ายโครงการเดิมจากเครื่อง Mac ขึ้น Google Drive
1. เปิดเว็บในเครื่อง Mac (`http://localhost:8080`) → กด **⚙️ ตั้งค่า** → กด **📄 Export JSON**
2. เปิดเว็บ GitHub Pages → ล็อกอิน → กด **⚙️ ตั้งค่า** → กด **⬆️ นำเข้าข้อมูลจาก Mac (JSON)** แล้วเลือกไฟล์ที่ดาวน์โหลดมา

### การเปิดใช้งานบน iPhone
เปิดลิงก์ GitHub Pages ใน Safari บน iPhone → กดปุ่ม **แชร์ (Share) → เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)** จะได้ไอคอน DMC Studio ใช้งานเต็มจอผ่าน 4G/5G ได้ตลอด 24 ชม.

---

## วิธีรันใช้งานแบบ Local บนเครื่อง Mac
ดับเบิลคลิกไฟล์ `start.command` หรือรันใน Terminal:
```bash
cd "/Users/kunthonseesam/Documents/MyWebApp/Art Department"
/opt/homebrew/bin/python3 server.py
```
เปิดเบราว์เซอร์ไปที่ `http://localhost:8080` (รหัสผ่านเริ่มต้น: `dmc2569`)
