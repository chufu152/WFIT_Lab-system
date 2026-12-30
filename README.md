# 潍坊理工学院实验室管理系统

实验室信息、课程、安全检查、三性实验认定、材料归档、报修、使用统计，以及预约、耗材、安全培训和开放管理。应用面向管理员、教师、学生、维修人员。

## 上线候选版

正式模式默认按人建号。首次启动先准备 WFIT_ACCOUNTS_FILE 和具名管理员。仅在隔离测试环境设置 WFIT_DEMO_ACCOUNTS=true 才会启用下文四个共享测试身份。演示版另有独立入口。

- [账号、性能与幂等规则](docs/13-上线规则与验证口径.md)
- [容量、浏览器与恢复结果](docs/14-上线演练与验收.md)
- [部署、禁用账号及回滚手册](docs/15-部署与回滚.md)

## 本地演示

Windows PowerShell 在项目根目录运行下列命令。需要 Java 17 JDK（含 javac）和 Node.js 24，不依赖 MySQL 或网络下载。

```powershell
.\tools\preview.ps1
```

打开 [本地演示](http://127.0.0.1:8181/)，用右上角切换角色。演示只监听本机，使用临时内存、模拟身份及模拟记录。关闭进程即清空。请勿录入真实人员或校内文件。演示共用正式版的 Java 业务规则、附件处理、前端业务模型及样式，有独立的轻量测试界面，未启用正式登录或数据库。

建议先试这三条路径。

1. 学生进入开放管理，选择模拟 A101。把预约时间改成同一天 11 点至 12 点，即可与 9 点至 11 点的课程相邻。重复预约会被拒绝。
2. 学生提交报修并附测试图片。切换管理员派给 worker，切换维修人员更新进度、完成维修。学生再次查看报修结果。
3. 教师选择三性实验认定，填写课程、类型、佐证。管理员审核后，教师查看认定结果。

## 正式应用构建

使用 Java 17、Maven 3.9、Node.js 24、npm 或 pnpm、MySQL 8。配置 JAVA_HOME、PATH 和依赖仓库访问。先在项目根目录执行以下命令。脚本运行单元检查、前端类型检查和 Vite 构建，再将页面打入 Spring Boot JAR。

```powershell
.\tools\build.ps1
```

若分开开发，前端在 frontend 下执行 npm install 和 npm run dev。Vite 将 /api 代理到本机 8080。后端可用 mvn -f backend/pom.xml spring-boot:run 启动。

### 数据库与密钥

在独立 MySQL 8 环境创建数据库，例如以下空库。使用现有的专用数据库账号并授予该库建表、引用外键及读写权限。服务启动执行 backend/src/main/resources/schema.sql，仅创建缺少的表并初始化写锁。

```sql
CREATE DATABASE IF NOT EXISTS wfit CHARACTER SET utf8mb4;
```

通过进程环境或密钥管理工具提供配置。不要在源码、命令历史、截图或项目文件中保存密码和密钥。

|变量|用途|
|---|---|
|WFIT_DB_URL|默认 jdbc:mysql://localhost:3306/wfit?serverTimezone=Asia/Shanghai&characterEncoding=UTF-8|
|WFIT_DB_USER、WFIT_DB_PASSWORD|数据库用户（默认 wfit）和必填密码|
|WFIT_JWT_KEY、WFIT_FILE_KEY|两份不同的 32 字节随机值，各自编码为标准 Base64。文件密钥必须独立备份并跨重启保持不变|
|WFIT_ACCOUNTS_FILE|正式模式的具名人员清单，格式见部署手册|
|WFIT_JWT_TTL|JWT 秒数，默认 900，退出后撤销服务端会话|
|WFIT_ADMIN_PASSWORD、WFIT_TEACHER_PASSWORD、WFIT_STUDENT_PASSWORD、WFIT_WORKER_PASSWORD|仅当 WFIT_DEMO_ACCOUNTS=true 时首次创建 admin、teacher、student、worker，至少 12 个字符且不超过 72 字节。不设置则跳过，已有账号不会重置|
|WFIT_BIND、WFIT_PORT|默认 127.0.0.1、8080。向校内开放前配置 HTTPS、访问控制及备份|

在 PowerShell 7 的全新隔离测试库中，可通过下面的示例在当前进程生成随机密钥。仅供首次测试，已有数据须使用原密钥。账号及数据库密码从受保护的运行环境注入。

```powershell
$env:WFIT_JWT_KEY = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:WFIT_FILE_KEY = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
java -jar backend/target/lab-1.0.0.jar
```

正式版默认地址为 [本地应用](http://127.0.0.1:8080/)。账号使用初次引导时定义的密码。登录凭证只在页面内存中保存，刷新页面需重新登录。

### 教务和设备系统样本

管理员先建实验室，再在课程安排或设备用量页载入单条 UTF-8 JSON。示例在 tools/samples/course.json 和 tools/samples/device.json。请按实际测试库调整编号、学院、时间等字段，检查后提交。同学期、同学院、同实验室只能导入一次设备汇总。样本导入用于对照字段，不代表校方系统已经连通。

## 验证

```powershell
.\tools\check-local.ps1
node tools/preview/server.mjs --test
```

第二条命令会短暂使用 8181 端口，先停止手动演示进程。它执行模拟身份、登记、并发时段互斥、安全检查、材料、维修及统计的接口检查。命令结束后演示数据自动丢弃。

正式版冒烟只在独立测试库执行。仅在隔离环境打开 WFIT_DEMO_ACCOUNTS=true，启动连接该测试库的应用，确认四个测试账号与当前进程的初始密码变量一致。运行下列脚本会向本机 8080 写入带 TEST 前缀的测试记录。执行后重启应用并按输出编号复核持久化。

```powershell
$env:WFIT_TEST_DATABASE = 'isolated'
node tools/smoke.mjs
```

文档入口见 [项目概述](docs/01-项目概述.md)、[架构设计](docs/02-系统架构设计.md)、[接口文档](docs/03-接口文档.md)、[里程碑](docs/04-项目里程碑.md)、[测试文档](docs/05-测试文档.md)。真实教务和设备接口、认定规范、统计口径与试点记录均须以校方资料为准。
