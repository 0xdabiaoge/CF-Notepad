# 📝 CF-Notepad (Cloudflare 私人记事本)

> 🔒 基于 **Cloudflare 全栈云原生架构（Workers + D1 + R2 + Assets）** 构建的**单用户、超高安全性私密记事本**。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node: >=22](https://img.shields.io/badge/Node-%3E%3D22-brightgreen.svg)](https://nodejs.org)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)

---

## 🌟 项目亮点

* **🛡️ 纯粹的单人私密空间**：
  * **零公开分享、零协作者、零未鉴权接口**，所有笔记与附件均在严格身份认证保护下。
  * 首次部署使用高强度一次性初始化口令（`SETUP_SECRET`），完成初始化后**初始化接口永久自我锁定**。
* **🔐 银行级多因素认证与设备信任体系**：
  * **Google Authenticator (TOTP)** 双因素认证，支持生成 10 个应急一次性恢复码。
  * **智能可信设备识别**：新设备必须完成 TOTP 二次验证；常用可信设备在有效期（默认 90 天）内凭密码直接登录，免去繁琐输入。
  * **TOTP 防重放**：同一动态验证码在 30 秒窗口内使用后立即作废，防止重放攻击。
  * **敏感操作二次确认（Step-up Auth）**：更换身份验证器、撤销设备、导出全部数据或下载备份前必须即时二次验证。
* **✍️ 现代化全功能富文本笔记**：
  * 基于 TipTap 引擎：支持多级标题、任务清单（ToDo）、代码块、表格、引用、字体颜色/高亮、图片嵌入与附件。
  * 树状笔记本管理、多标签分类、置顶、收藏、按日期归档、回收站（支持恢复与彻底销毁）。
  * **中文全文搜索**：基于 SQLite 索引快速定位标题与正文。
  * **历史版本快照与冲突保护**：每次手动保存自动生成版本快照，支持版本回退；支持多端并发编辑冲突检测。
* **⚡ 生产力扩展**：
  * 每日笔记（Daily Notes）、闪念速记（Quick Capture）、内置模版库（周报/会议/读书笔记）。
  * 跨笔记聚合待办事项与定时提醒。
* **☁️ 云原生零成本与高可用**：
  * 前端 SPA + PWA 支持，可直接“添加到手机主屏幕”作为 App 使用。
  * **IndexedDB 离线缓存**：无网环境下自动保存本地离线草稿，恢复网络后自动无缝回传。
  * **R2 私有对象存储**：图片和附件直传 Cloudflare R2，严格通过鉴权流式下载。
  * 支持一键导出 Markdown / HTML / 纯文本 / JSON，支持生成 AES-256-GCM 加密备份包。

---

## 🌐 Cloudflare 网页端 (Dashboard) 手动部署教程

本教程适合**直接在 Cloudflare 网页控制台进行全图形化手动部署**。不需要复杂的服务器配置，跟着以下步骤即可轻松上线。

### 📋 准备工作

1. 登录 **[Cloudflare 控制台 (Dashboard)](https://dash.cloudflare.com/)**。
2. 准备好本项目代码（可以先 Fork 或推送至你的 **GitHub 私有仓库**）。

---

### 第一步：在网页端创建 D1 数据库并执行建表

1. 登录 Cloudflare 控制台，在左侧导航栏点击 **Storage & Databases (存储和数据库)** ➡️ **D1 SQL Database**。
2. 点击右上角的 **Create database (创建数据库)**。
3. **Database name (数据库名称)** 输入：`cf-notepad-db`，点击 **Create**。
4. 创建完成后，页面会自动进入该数据库。切换到 **Console (控制台)** 标签页。
5. 将本项目 [`migrations/`](migrations/) 文件夹下的 SQL 文件内容复制并粘贴到 Console 输入框中执行建表：
   * 打开 `migrations/0001_initial.sql`，复制全部内容，粘贴到 D1 控制台的输入框中，点击 **Execute (执行)**。
   * 依次打开 `migrations/0002_session_step_up.sql`、`migrations/0003_authenticator_changes.sql` 和 `migrations/0004_totp_replay_protection.sql` 粘贴并执行。
   * *(看到页面提示 query executed successfully 即表示数据库表结构初始化完毕)*。

---

### 第二步：在网页端创建 R2 附件存储桶

1. 在 Cloudflare 左侧导航栏点击 **Storage & Databases** ➡️ **R2 Object Storage**。
2. 点击右上角的 **Create bucket (创建存储桶)**。
3. **Bucket name (存储桶名称)** 输入：`cf-notepad-files`。
4. **Location (位置)** 选择 `Automatic (自动)`，点击 **Create bucket**。

---

### 第三步：在网页端创建 Worker 应用

1. 在 Cloudflare 左侧导航栏点击 **Compute (Workers) & Pages**。
2. 点击 **Create application (创建应用程序)** ➡️ 选择 **Workers** ➡️ 点击 **Create Worker**。
3. 给你的 Worker 命名（例如 `cf-notepad`），点击页面底部的 **Deploy (部署)** 完成初始创建。

---

### 第四步：在 Worker 中配置资源绑定 (Bindings)

创建完 Worker 后，需要将前面创建的 D1 数据库和 R2 存储桶绑定到该 Worker 上：

1. 进入你刚刚创建的 `cf-notepad` Worker 页面，点击 **Settings (设置)** 选项卡。
2. 在左侧菜单点击 **Bindings (绑定)**：
   * **绑定 D1 数据库**：
     * 点击 **Add (添加)** ➡️ 选择 **D1 database**。
     * **Variable name (变量名称)**：必须填 `DB`（全大写）。
     * **D1 database (选择数据库)**：选择在第一步创建的 `cf-notepad-db`。
     * 点击 **Save (保存)**。
   * **绑定 R2 存储桶**：
     * 点击 **Add (添加)** ➡️ 选择 **R2 bucket**。
     * **Variable name (变量名称)**：必须填 `FILES`（全大写）。
     * **R2 bucket (选择存储桶)**：选择在第二步创建的 `cf-notepad-files`。
     * 点击 **Save (保存)**。

---

### 第五步：在网页端设置环境变量与加密密钥 (Variables & Secrets)

在 `cf-notepad` Worker 页面，进入 **Settings (设置)** ➡️ **Variables and Secrets (变量与机密)**：

#### 1. 添加普通环境变量 (Environment Variables)
点击 **Add**，依次添加以下 5 个普通变量：

| Variable Name (变量名) | Value (变量值) | 说明 |
| :--- | :--- | :--- |
| `ENVIRONMENT` | `production` | 生产环境标识（强制启用安全 Cookie） |
| `TRUSTED_DEVICE_DAYS` | `90` | 可信设备免二次验证的天数 |
| `SESSION_IDLE_DAYS` | `7` | 会话空闲过期天数 |
| `SESSION_ABSOLUTE_DAYS` | `30` | 会话最长有效期天数 |
| `MAX_ATTACHMENT_BYTES` | `26214400` | 单个附件最大字节数（25MB） |

#### 2. 添加加密机密 (Secrets)
在同一页面的 **Secrets (机密)** 区域，点击 **Add**，分别添加以下 3 个加密机密（值在网页上会被加密隐藏）：

1. **`SETUP_SECRET`**：
   * 输入一个只有你自己知道的初始化口令（例如：`MyNotepad@2026!SetupPass`）。
   * *(首次在网页打开记事本时需要输入该口令进行管理员注册)*。
2. **`ENCRYPTION_KEY`**：
   * 输入 32 字节随机密钥，用于加密 TOTP Secret。
3. **`BACKUP_KEY`**：
   * 输入 32 字节随机密钥，用于加密数据备份包。

> 💡 **如何生成 32 字节随机密钥？**  
> 你可以在任意电脑的终端运行以下命令快速生成两串高强度密钥：  
> `node -e "console.log('ENCRYPTION_KEY:', require('crypto').randomBytes(32).toString('base64url')); console.log('BACKUP_KEY:', require('crypto').randomBytes(32).toString('base64url'));"`

全部配置完成后，点击 **Deploy / Save** 保存。

---

### 第六步：在网页端设置定时触发器 (Cron Triggers)

记事本需要定时清理过期会话并触发提醒：

1. 进入 `cf-notepad` Worker 的 **Settings (设置)** ➡️ **Triggers (触发器)**。
2. 滚动到 **Cron Triggers (Cron 触发器)** 区域，点击 **Add Cron Trigger**。
3. 依次添加以下两条 Cron 规则：
   * 第一条：`15 3 * * *`（每天凌晨自动清理过期会话与垃圾数据）
   * 第二条：`*/15 * * * *`（每 15 分钟检查定时提醒）

---

### 第七步：在网页端关联代码与构建 (Build & Deploy)

Cloudflare Workers 现已支持直接在网页控制台通过 Git 关联进行构建：

1. 进入 `cf-notepad` Worker 页面，进入 **Builds**（或 **Deployments** ➡️ **Manage Builds**）。
2. 点击 **Connect a Git repository (连接 Git 仓库)**。
3. 选择你的 **GitHub 账号** 与存放本项目的 **私有仓库 (Private Repo)**。
4. 在构建配置页填写：
   * **Build command (构建命令)**：`npm run build`
   * **Deploy command / Output directory**：选择默认或读取项目中的 `wrangler.toml`。
5. 点击 **Save and Deploy (保存并部署)**。
6. Cloudflare 将在云端自动拉取代码、安装依赖、编译前端并发布上线！

> 💡 *提示：如果你在本地电脑已安装 Wrangler，也可以在本地执行 `npm run deploy`，它会自动将代码同步推送到该 Worker。*

---

### 第八步：首次访问并完成初始化绑定

1. 部署完成后，在 Worker 页面点击顶部给出的访问链接（形如 `https://cf-notepad.<你的子域>.workers.dev`）。
2. 浏览器打开后会展示 **“初始化私人记事本”** 页面：
   * **部署初始化密钥**：输入在【第五步】中设置的 `SETUP_SECRET`。
   * **管理员账号**：输入你想设置的登录用户名。
   * **管理员密码**：输入管理员登录密码。
3. 点击“继续”，页面会展示 **Google Authenticator（谷歌身份验证器）二维码** 与密钥明文：
   * 打开手机上的 Google Authenticator，扫描屏幕上的二维码。
   * 输入 App 生成的 6 位动态验证码，点击“完成初始化”。
4. 页面将生成 **10 个应急一次性恢复码**（Recovery Codes）：
   * ⚠️ **请务必将恢复码复制并妥善保存在安全处（如密码管理器）**。
   * 当更换手机无法使用验证器时，恢复码是登录系统的唯一后备凭证。
5. 点击“我已妥善保存”，系统即可进入记事本主界面！
6. **此时初始化通道已永久关闭**，系统将拒绝任何未经授权的初始化请求。

---

### 🛡️ 第九步：生产环境加固（强烈推荐）

为了达到银行级的安全防护，建议在 Cloudflare 网页控制台完成以下加固：

1. **绑定自定义域名（Custom Domain）**：
   * 进入 `cf-notepad` Worker ➡️ **Settings** ➡️ **Domains & Routes** ➡️ 点击 **Add** ➡️ 选择 **Custom Domain**。
   * 输入你在 Cloudflare 托管的域名（例如 `notes.yourdomain.com`），点击绑定。
   * 绑定自定义域名后，生产环境的 Cookie 会自动启用最严苛的 `__Host-` 前缀及 HTTPS-Only 隔离保护。
2. **禁用默认的 `workers.dev` 域名**：
   * 在 Domains & Routes 页面中，将 `cf-notepad.xxx.workers.dev` 路由设置为 **Disable (禁用)**，仅允许通过你自己的私有域名访问，避免公开子域探测。

---

## 💻 本地开发与测试

如果你想在本地进行二次开发或测试：

```bash
# 1. 复制本地环境变量文件
cp .dev.vars.example .dev.vars

# 2. 编辑 .dev.vars 填入本地测试用的随机密钥

# 3. 应用本地 SQLite 数据库迁移
npm run db:migrate:local

# 4. 启动本地开发服务 (支持前端热重载与本地 Worker 模拟)
npm run dev
```

本地服务默认地址：`http://127.0.0.1:8787`

---

## ❓ 常见问题 (FAQ)

#### Q1: 如果手机丢失或误删了身份验证器怎么办？
* 在登录界面点击“无法获取验证码？使用恢复码登录”，输入初始化时保存的 10 个应急恢复码中的任意一个即可登录。
* 登录后进入 **设置** ➡️ **安全中心**，重新绑定新的身份验证器。

#### Q2: 什么是“可信设备”机制？
* 在新设备首次登录时，必须输入“账号密码 + 6位动态验证码”。
* 登录成功后，系统会颁发一个加密可信设备凭据（默认有效期 90 天）。在同一台常用设备上再次登录只需输入密码即可。
* 你可以在 **设置 -> 可信设备列表** 中随时查看已授权设备，并一键撤销丢失或不再使用的设备。

#### Q3: 如何备份与恢复我的笔记？
* **常规导出**：随时在界面上一键导出为 Markdown、HTML、纯文本或完整结构化 JSON。
* **加密备份包**：在设置页面点击“创建加密备份”，系统将全量数据通过 `BACKUP_KEY` 打包为加密归档文件，支持校验与恢复。

---

## 📄 开源许可证

本项目采用 [MIT License](LICENSE) 开放源代码许可证。
