# 📝 CF-Notepad（Cloudflare 全球边缘私密记事本）

一个完全运行在 **Cloudflare 全球边缘网络（Workers + D1 + R2 + Assets）** 上的高安全性个人私密记事本系统。

无需自己的服务器或云主机，依托 Cloudflare 免费额度即可全球极速秒开、离线可用、数据全加密存储。

---

## ✨ 核心特性

- 🔒 **双因素安全问答体系**：摒弃复杂的谷歌验证器，采用简单灵活的**安全问答体系（支持设置 3~5 个自定义问题）**。每次登录从问题库中**随机抽取 1 个**进行验证，防止任何未授权访问；修改安全问题或密码时**强制注销全部在线设备**。
- 🛡️ **硬件级密码学加密**：
  - 管理员密码与安全问答答案均采用 **Argon2id** 算法加盐哈希（防彩虹表与碰撞攻击）。
  - 导出归档与 R2 云端备份采用 **AES-256-GCM** 硬件级加密。
  - 会话支持 `HttpOnly` + `SameSite=Strict` + `__Host-` 安全 Cookie 与 CSRF Token 双重防御。
- ⚡ **现代化富文本编辑体验**：
  - 基于 Tiptap / Prosemirror 核心，支持 Markdown 快捷输入、待办任务清单、代码高亮、多级列表、表格、实时字符统计。
  - 图片/文件直接拖拽或粘贴，自动加密直传 **Cloudflare R2** 私有存储桶。
  - 自动毫秒级防抖草稿保存与完整**历史版本回滚**（Revision History）。
- 🔍 **SQLite FTS 全文检索**：内置 SQLite FTS5 三元组（Trigram）分词，毫秒级检索中文与英文笔记。
- 📱 **PWA 离线支持**：支持安装到电脑桌面与手机主屏幕，断网时依靠本地 IndexedDB 离线秒开与编辑，联网自动双向同步。
- 💾 **数据完全自主可控**：支持一键导出完整 JSON / Markdown 数据包、导入备份合并、一键云端生成加密备份归档。

---

## 🚀 Cloudflare 网页端全新部署指南（只需 5 步）

> 💡 **准备工作**：一个免费的 [Cloudflare 账号](https://dash.cloudflare.com/)，并将本项目 Fork 或上传到你自己的 GitHub 仓库。

---

### 第一步：在 CF 网页端创建 D1 数据库与 R2 存储桶

1. **创建 D1 数据库**：
   * 登录 Cloudflare 控制台，点击左侧菜单 **存储和数据库 (Storage & Databases)** ➡️ **D1 SQLite 数据库**。
   * 点击右上角 **“创建数据库 (Create Database)”**，名称填写：`cf-notepad-db`，点击保存。
   * **记录 Database ID**：进入刚刚创建的 `cf-notepad-db` 数据库概览页，复制其中的 **Database ID**（一串 36 位的 UUID，如 `7f1ed976-xxxx-xxxx-xxxx-xxxxxxxxxxxx`）。

2. **创建 R2 存储桶**：
   * 点击左侧菜单 **存储和数据库** ➡️ **R2 对象存储**。
   * 点击 **“创建存储桶 (Create Bucket)”**，名称填写：`cf-notepad-files`，点击保存。

---

### 第二步：在 D1 控制台一键执行建表（仅需 1 次）

1. 进入刚刚创建的 **`cf-notepad-db`** 数据库，切换到 **控制台 (Console)** 标签页。
2. 打开本项目根目录下的 [`schema.sql`](schema.sql) 文件，**全选复制其中的全部内容**。
3. 粘贴到控制台输入框中，点击蓝色的 **“执行 (Execute)”** 按钮。
4. 提示 **`此查询已成功执行`** 即代表所有数据表初始化完毕！

---

### 第三步：配置项目的 D1 数据库 ID 并推送到 GitHub

1. 打开本项目根目录下的 [`wrangler.toml`](wrangler.toml) 文件。
2. 将其中的 `database_id` 修改为你第一步复制的 D1 ID：
   ```toml
   [[d1_databases]]
   binding = "DB"
   database_name = "cf-notepad-db"
   database_id = "你的-D1-Database-ID"
   ```
3. 在本地终端提交并推送到你的 GitHub 仓库：
   ```powershell
   git add wrangler.toml
   git commit -m "chore: configure d1 database_id"
   git push
   ```

---

### 第四步：在 Cloudflare 创建并部署 Worker

1. 在 Cloudflare 控制台，点击左侧菜单 **计算 (Workers 和 Pages)** ➡️ **概览** ➡️ 点击 **“创建应用程序 (Create Application)”**。
2. 选择 **“连接到 Git (Connect to Git)”**，选择你的 `CF-Notepad` GitHub 仓库。
3. 构建参数保持默认：
   * **项目名称**：`cf-notepad`
   * **构建命令**：`npm run build`
   * **部署命令**：`npx wrangler deploy`
4. 点击右下角 **“部署 (Deploy)”**。

---

### 第五步：添加 3 个加密机密（Secrets）

在部署完成后，进入 `cf-notepad` Worker 页面 ➡️ 点击 **设置 (Settings)** ➡️ **变量和机密 (Variables and Secrets)** ➡️ 点击 **`+ 添加`**：

> 💡 密钥支持填写**任意 64 位以内的自定义密码或随机字符**（如 `MySecret2026!`）：

| 变量名（左侧“密钥”） | 变量值（右侧“值”） | 右侧【密钥】勾选框 | 说明 |
| :--- | :--- | :---: | :--- |
| `SETUP_SECRET` | 你的初始化密钥（如 `MySetupSecret2026!`） | ✅ **勾选** | 首次在网页打开记事本时用于初始化注册 |
| `ENCRYPTION_KEY` | 你的加密密码（如 `MyEncKey2026!`） | ✅ **勾选** | 系统 AES 密钥派生基础 |
| `BACKUP_KEY` | 你的备份密码（如 `MyBackupKey2026!`） | ✅ **勾选** | 导出加密备份包密钥 |

添加完成后点击保存。

---

### 第六步：打开记事本网页并完成首次初始化

1. 点击 Worker 概览页面右上角的 **【🌐 访问】** 链接（或者进入你绑定的自定义域名）。
2. 页面将自动显示 **“初始化私人记事本”**：
   * **部署初始化密钥**：输入刚才在 CF 设置的 `SETUP_SECRET`
   * **管理员账号 / 密码**：设置你自己的登录账号与密码
   * **安全问答设置**：填写 **3 到 5 个安全问题及答案**（支持直接从下拉预设问题中选择或手动输入）
3. 点击 **“完成初始化并进入记事本”**，即可直接秒开进入系统！🎉

---

## 🔒 账号与安全管理

进入记事本后，点击左下角 **“设置”** ➡️ **“安全中心”**：

- **重新配置安全问题**：需要验证当前密码，保存后**系统将立即销毁所有设备会话并强制退出**，下次登录需使用新问题作答。
- **修改管理员密码**：修改后强制注销其他已登录设备。
- **活动会话管理**：清晰查看登录设备列表，支持一键注销其他异常设备。
- **安全审计日志**：自动记录所有登录、问答核验及敏感操作时间与 IP 段。

---

## 📄 开源许可证

本项目采用 [MIT 许可证](LICENSE) 开源。
