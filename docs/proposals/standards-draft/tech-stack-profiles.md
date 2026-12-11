---
verified: 2026-12-11
status: discussing
date: 2026-12-11
skill_id: tech-stack-profiles
referenced_by: S2-03, S2-04
mount_scope: shared-profile
---

# 公司四大技术栈工程附表（Tech Stack Profiles）

> **草案声明（`status: discussing`）**：本文件为 [S2-03 工程包目录与脚手架设计规范](S2-03-ta-scaffold-spec.md) 与 [S2-04 技术栈、中间件与部署架构规范](S2-04-ta-deploy-nfr-spec.md) **共用**的四主力技术栈标准附表，覆盖 **TS/React、Java、Go、Vue 3**。定稿审批后将随 5 份规范一并迁入 `docs/engineering/standards/`，并按项目的 `stack_lock` 自动装配进 Orbyt `ProjectWorkspace` 与 `TaskBrief`。

---

## 1. 使用规则与跨栈通用约束

1. **版本锁定规则（与 `S2-04` 一致）**：公司不强制全员锁死单一小版本；以下均为**推荐主版本基线**，每个 T3 项目必须在 `S2-04` 文件头 `stack_lock` YAML 中显式锁定本项目精确版本（并由包管理器锁文件 `pnpm-lock.yaml` / `pom.xml` / `go.mod` 落地），严禁同一仓库内 AI 或研发混用跨代 API。
2. **信创兼容总开关（`xinchuang_enabled`）**：仅当项目 `stack_lock.xinchuang_enabled: true` 时，各 Profile 中的信创构建与方言条款才作为强制门禁生效；为 `false` 时自动跳过。
3. **自动化架构依赖门禁（Fitness Functions）分级策略**：
   - **T3 新建项目（0→1 / 重大重构）**：必须作为 **P0 脚手架任务**的硬验收项一次配齐并接入本地校验与 CI，未配置或未通过门禁禁止解锁 P1 业务任务；
   - **存量遗留项目（T2 演进）**：允许在项目架构文档显式登记历史目录豁免基线（baseline ignore），但**所有新增模块目录与新建 Feature 切片必须启用门禁**，阻断坏依赖继续扩散。
4. **确定性校验前置铁律**：无论何种技术栈，端侧研发 Agent（或真人）交卷前必须按本表配置的 `verify_commands` 跑通「编译/类型检查 → 静态 Lint → 架构依赖门禁 → 单元测试」，全绿后才允许进入独立只读 **代码审查 Agent（`S3-03`）**。

---

## 2. 四大技术栈工程标准一屏对照

| 维度 | Profile A：TS / React（含 Node 后端） | Profile B：Java（企业后端） | Profile C：Go（基础/高并发服务） | Profile D：Vue 3（Web 前端） |
| --- | --- | --- | --- | --- |
| **推荐基线** | Node 20/22 LTS · TS 5 (`strict`) · React 18/19 · Vite · Hono/NestJS · `pnpm` | JDK 17/21 LTS · Spring Boot 3.x · Maven/Gradle | Go 1.22+ LTS · `net/http`/Gin/Echo | Node 20/22 LTS · TS 5 (`strict`) · Vue 3 (`<script setup>`) · Vite · Pinia · `pnpm` |
| **目录骨架模式** | Monorepo 分层包 + 后端 6 文件域模块 + 前端 Feature-First | 务实模块化单体 / 多模块（`api` / `app` / `domain` / `infra` / `readmodel`） | Standard Layout + 原生 `internal/<domain>/` + `pkg/contracts/` | Feature-First（`routes` / `components/ui` / `shared` / `features/<domain>`） |
| **架构依赖门禁** | `dependency-cruiser`（`pnpm run check:arch`） | `ArchUnit`（作为 JUnit 5 测试强制运行） | 原生 `internal/` + `golangci-lint`（`depguard`） | `dependency-cruiser`（`pnpm run check:arch`） |
| **DDL 迁移工具** | Drizzle Kit / Prisma Migrate（代码版本化迁移） | Flyway / Liquibase（版本化 SQL 迁移） | `golang-migrate` / `goose`（成对 `up`/`down` 迁移） | N/A（仅消费契约类型） |
| **测试框架基线** | Vitest（单测/集成）+ Playwright（E2E） | JUnit 5 + AssertJ + Testcontainers | 标准 `testing` + `go test -race` + `testify` | Vitest + Vue Test Utils + Playwright |
| **默认必跑校验** | `check:arch` → `typecheck` → `lint` → `test` | `compile` → `checkstyle/spotbugs` → `test`（含 ArchUnit） | `go vet` → `golangci-lint`（含 depguard）→ `go test -race` | `check:arch` → `vue-tsc` → `lint` → `test` |

---

## 3. Profile A｜TypeScript / React（Node.js / pnpm Monorepo）

### 3.1 推荐目录骨架（前后端同仓或分仓通用）

```text
<repo-root>/
├── apps/
│   ├── web/src/
│   │   ├── routes/                    # 薄路由壳：仅鉴权守卫与页面挂载，禁写复杂业务逻辑
│   │   ├── components/ui/             # 原子无业务设计系统组件（如 shadcn/ui）
│   │   ├── shared/                    # api-client（带 trace_id / Idempotency-Key）、sse-client、壳布局
│   │   └── features/<domain>/         # 功能切片（与业务 L4/L5 域对齐）
│   │       ├── index.ts               # 唯一对外出口
│   │       ├── api.ts                 # 严格复用 @<org>/contracts 类型，仅调 shared/api-client
│   │       ├── hooks.ts               # TanStack Query（Server State）+ 事件刷新联动
│   │       ├── components/            # 纯展示与交互组件（禁直接 fetch / 禁引 api-client）
│   │       └── <Page>.tsx             # 页面组装与布局
│   └── api/src/
│       └── modules/                   # 模块化单体业务域（严禁跨模块越界写表）
│           ├── platform/              # L0 横切底座：鉴权、策略网关、事务、Outbox、脱敏日志、配置校验
│           ├── <domain>/              # 标准 6 单元模块
│           │   ├── index.ts           # 【强制】唯一对外出口
│           │   ├── routes.ts          # 【强制】路由 + Zod 契约校验 + 权限/trace_id 注入
│           │   ├── service.ts         # 【强制】业务规则、状态机、事务协调、写 Outbox 瘦事件
│           │   ├── repo.ts            # 【强制】唯一写表归属层（支持透传事务句柄 tx）
│           │   ├── internal/          # 【按需】纯算法/内部子模块，对外不可见
│           │   └── __tests__/         # 就近单测与集成测试
│           └── read-models/           # 专门只读跨表聚合查询（严禁包含任何写库语句）
├── packages/
│   ├── contracts/                     # L1 唯一契约真相源：Zod Schema / DTO / 状态枚举 / 错误码 / 事件类型
│   └── <pure-core>/                   # L2 零 DB/HTTP 依赖纯领域内核（如状态机、工作流引擎、适配器接口）
└── .dependency-cruiser.cjs            # P0 脚手架必配架构依赖门禁
```

### 3.2 `dependency-cruiser` 强制门禁规则集

| 规则 ID | 拦截条件（不合规即 CI/本地校验失败） |
| --- | --- |
| `no-circular` | 全仓业务模块、公共包与前端切片零循环依赖 |
| `apps-no-cross-import` | `apps/web` 与 `apps/api` 严禁互相直接 `import` 源码，仅共享 `packages/contracts` |
| `pure-packages-no-infra` | `packages/contracts` 及纯内核包严禁引入 `drizzle-orm` / `pg` / `hono` / `express` / `react` |
| `module-facade-only` | `modules/<A>` 严禁直接导入 `modules/<B>/(routes\|service\|repo\|internal)/*`，只允许导入 `modules/<B>/index.ts` |
| `module-layer-direction` | 按项目声明的模块分层 DAG（如 `L0 → L1 → L2 → L3`）禁止反向依赖及平级模块互引 |
| `read-models-readonly` | 写域模块禁止反向依赖 `read-models/`；`read-models/` 禁止引入任何写入工具或跨表写方法 |
| `web-feature-isolation` | `features/<A>` 严禁跨入 `features/<B>` 内部文件（仅可经 `features/<B>/index.ts`） |
| `web-components-no-fetch` | `features/*/components/**` 严禁引入 `shared/api-client` 或裸调全局 `fetch`，必须经本切片 `hooks.ts` |

### 3.3 校验命令模板、状态规范与严禁项

```yaml
verify_commands:
  arch_gate: "pnpm run check:arch"
  typecheck: "pnpm run typecheck"
  lint: "pnpm run lint"
  unit_test: "pnpm run test"
  build: "pnpm run build"
```

- **状态分家铁律**：所有服务端返回数据归 TanStack Query（或同类查询缓存库）托管，严禁抄录进全局 Zustand / Redux Store；全局 Store 仅存纯 UI 态（侧栏展开、主题、临时选区）。
- **测试替身原则**：80% 毫秒级纯单测 + 15% 隔离实库集成测；外部对象存储与三方 API 优先编写**内存 Fake**，严禁满屏 `vi.mock()` 制造虚假绿灯。
- **严禁项**：禁关闭 TS `strict`、禁未说明理由的 `as any` / `@ts-ignore`、禁业务层绕过迁移工具手工改库表、禁在组件中硬编码状态机字符串而不引用 `packages/contracts`。

---

## 4. Profile B｜Java（Spring Boot / Maven or Gradle）

### 4.1 推荐目录骨架（务实模块化单体 / 多模块，借鉴阿里 COLA 裁剪）

> **裁剪原则**：遵循“按业务域分包 + 域内清晰四层”，**禁止为了形式主义强拆十几个空壳 Maven 子模块**；仅当独立部署或跨进程共享契约（如 RPC/SDK）时才拆独立 Maven Artifact。

```text
<repo-root>/
├── <app>-contracts/                   # 【跨服务/客户端共享契约】DTO / Request / Response / 枚举 / 错误码 / 事件定义（零 Spring/DB 依赖）
├── <app>-server/                      # 主应用模块（模块化单体可按业务域分包）
│   └── src/main/java/<base-pkg>/
│       ├── platform/                  # L0 横切底座：统一鉴权/数据权限拦截器、全局异常处理、Outbox、trace_id MDC、脱敏序列化、配置校验
│       ├── <domain>/                  # 单个业务域（对应 L3/L4 聚合域）
│       │   ├── facade/                # 【唯一跨模块出口】供其他域进程内调用的接口与 DTO（严禁直接暴露 Entity/Mapper）
│       │   ├── api/                   # Controller + 参数校验（@Valid）+ 权限注解（禁写业务逻辑与 SQL）
│       │   ├── application/           # 事务编排 Service、状态机驱动、写 Outbox 瘦事件
│       │   ├── domain/                # 领域模型、状态跃迁规则、纯计算逻辑（零 Spring Web 依赖）
│       │   └── infra/                 # 唯一写表归属层（Mapper / Repository / Entity / 外部 PT 底座防腐适配器）
│       └── readmodel/                 # 专门只读跨表复杂列表/统计查询（仅允许 SELECT，严禁 INSERT/UPDATE/DELETE）
│   └── src/main/resources/
│       └── db/migration/              # Flyway 版本化 SQL 脚本（V0001__init.sql，严禁原地修改已执行脚本）
└── src/test/java/<base-pkg>/
    └── arch/ArchitectureRulesTest.java # 【P0 脚手架必配】ArchUnit 依赖与表归属门禁
```

### 4.2 `ArchUnit` 强制门禁规则集（随 `mvn test` / `gradle test` 自动阻断）

| 规则 ID | 拦截条件（`ArchitectureRulesTest` 必含断言） |
| --- | --- |
| `no_cycles_between_domains` | `slices().matching("..(<base-pkg>).(*)..").should().beFreeOfCycles()` 业务域间零循环依赖 |
| `layered_direction` | `api` → `application` → `domain` ← `infra`（或 `application` → `infra`）；严禁 `domain` 依赖 `api`/`jakarta.servlet`、严禁 `infra` 反向依赖 `api` |
| `domain_facade_only` | 域 `<A>` 严禁访问域 `<B>` 的 `application`/`domain`/`infra` 包，跨域调用仅允许访问 `<B>.facade` |
| `single_table_owner` | `<domain>.infra.*Mapper` / `*Repository` 仅允许被同 `<domain>` 内部访问，严禁跨域直接注入其他域 Mapper 写表 |
| `contracts_pure` | `contracts` 包严禁依赖 `org.springframework.*`、`com.baomidou.*`、`jakarta.persistence.*` |
| `no_field_injection` | 统一强制构造器注入，禁止 `@Autowired` 字段注入（保障纯单测可构造） |
| `no_stdout_logging` | 禁止 `System.out` / `e.printStackTrace()`，必须走 SLF4J 脱敏结构化日志 |

### 4.3 校验命令模板、严禁项与信创条款

```yaml
verify_commands:
  # Maven 基线（Gradle 替换为 ./gradlew spotlessCheck check test）
  arch_gate: "mvn -B test -Dtest=ArchitectureRulesTest"
  compile: "mvn -B test-compile"
  lint: "mvn -B checkstyle:check spotbugs:check"
  unit_test: "mvn -B test"
  package: "mvn -B package -DskipTests"
```

- **数据与迁移纪律**：金额统一使用 `BigDecimal`（严禁 `float/double`）；时间统一使用 `Instant` / `OffsetDateTime`（或明确时区的 `LocalDateTime`）；MyBatis XML / QueryWrapper 严禁 `${...}` 字符串拼接防 SQL 注入；大数据量导入导出强制使用流式库（如 EasyExcel），严禁一次性全表 `selectList()` 撑爆堆内存。
- **配置 Fail-Fast**：所有必需配置类加 `@ConfigurationProperties` + `@Validated` + `@NotBlank`/`@NotNull`，缺失配置在容器启动瞬间阻断。
- **信创开关条款（仅 `xinchuang_enabled: true` 生效）**：
  - 基础镜像与 JDK 须支持 `linux/amd64` + `linux/arm64`（鲲鹏）双架构（如毕昇 JDK / 龙蜥 / 标准 OpenJDK ARM64 镜像）；
  - Flyway/MyBatis SQL 严禁使用 MySQL/PG 私有方言函数（如 `GROUP_CONCAT`、非标 `ON DUPLICATE KEY` 须经兼容适配层或按目标国产 DB 如达梦/金仓做兼容验证）；表列名全部小写下划线且避开国产数据库保留字（如 `ORDER`、`LEVEL`、`COMMENT`、`VALUE`、`USER`）。

---

## 5. Profile C｜Go（Standard Layout + `internal/`）

### 5.1 推荐目录骨架（利用语言级 `internal/` 强物理边界）

```text
<repo-root>/
├── cmd/
│   └── <service>/main.go              # 进程入口：配置校验 Fail-Fast、依赖装配、SIGTERM 优雅停机（禁写业务逻辑）
├── pkg/
│   └── contracts/                     # 对外与跨服务共享 DTO / API 错误码 / 事件载荷（零 DB/HTTP 框架依赖）
├── internal/                          # Go 编译器强制对外不可见
│   ├── platform/                      # L0 横切底座：config（struct 校验）、logger（slog JSON 脱敏）、auth、outbox、tx
│   ├── <domain>/                      # 业务域（对应 L3/L4 聚合）
│   │   ├── facade.go                  # 【对外导出类型/方法】其他 internal 域只调本文件声明的接口
│   │   ├── handler.go                 # HTTP/RPC 路由与参数解码校验（透传 context.Context）
│   │   ├── service.go                 # 业务编排、状态机校验、事务与 Outbox 写入
│   │   ├── repo.go                    # 唯一写表归属（sqlc / pgx / gorm 封装，非导出内部辅助结构体）
│   │   └── domain_test.go             # 就近单测（优先表驱动测试 + 内存 Fake）
│   └── readmodel/                     # 专门只读聚合查询（注入只读 DB 连接或纯 SELECT 约束）
├── migrations/                        # golang-migrate / goose 成对迁移脚本（000001_init.up.sql / .down.sql）
└── .golangci.yml                      # P0 脚手架必配 Lint 与 depguard 架构门禁
```

### 5.2 `internal/` + `golangci-lint`（`depguard`）强制门禁规则集

| 规则 ID / 检查器 | 拦截条件（`.golangci.yml` 必启项） |
| --- | --- |
| `compiler_cycle_check` | Go 编译器原生禁止任意包循环依赖 |
| `depguard:contracts_pure` | `pkg/contracts` 严禁引入 `database/sql`、`github.com/jackc/pgx`、`gorm.io/*`、`github.com/gin-gonic/*` |
| `depguard:layer_rules` | `internal/platform` 严禁反向引入任何业务域；平级业务域间按项目 DAG 禁止违例 import |
| `depguard:no_default_http` | 禁止使用无超时的 `http.DefaultClient` 与 `http.Get`/`http.Post` 裸调用，必须使用 `platform/httpclient` 带超时客户端 |
| `errcheck` + `wrapcheck` | 严禁忽略 `error` 返回值，跨包边界透传错误须带上下文信息 |
| `bodyclose` + `contextcheck` | 强制关闭 HTTP `resp.Body`、强制全链路透传 `ctx context.Context`（承载 `trace_id` 与超时取消） |
| `gosec` | 静态拦截 SQL 拼接、硬编码密钥与不安全加密算法 |

### 5.3 校验命令模板、严禁项与信创条款

```yaml
verify_commands:
  arch_gate: "golangci-lint run ./..."
  typecheck: "go vet ./..."
  lint: "golangci-lint run ./..."
  unit_test: "go test -race -count=1 ./..."
  build: "go build ./cmd/..."
```

- **并发与资源底线**：所有 Goroutine 必须绑定 `ctx.Done()` 或显式生命周期收口（如 `errgroup`），严禁无退出条件的后台裸 Goroutine 引发泄漏；所有对外请求必须配置连接超时与整请求超时；并发测试必须开 `-race`。
- **信创开关条款（仅 `xinchuang_enabled: true` 生效）**：
  - 优先采用纯 Go 驱动实现 `CGO_ENABLED=0` 静态编译，CI 同时输出 `GOOS=linux GOARCH=amd64` 与 `GOOS=linux GOARCH=arm64` 双架构产物并做容器镜像多架构清单打包；
  - 若目标国产数据库依赖 CGO 驱动，必须在 `S2-04` 显式登记 `INFRA-xx` P0 任务准备对应架构编译镜像与动态库基线。

---

## 6. Profile D｜Vue 3（TypeScript / Vite / Pinia）

### 6.1 推荐目录骨架（Feature-First + 逻辑与 UI 物理分家）

```text
<repo-root>/
├── src/
│   ├── routes/                        # Vue Router 薄路由配置与登录/菜单权限守卫
│   ├── components/ui/                 # 原子无业务组件库薄封装（如 Element Plus / Ant Design Vue 统一封装）
│   ├── shared/                        # api-client（拦截器注入 token / trace_id / 幂等键 / 统一错误信封）、sse-client、壳布局
│   ├── stores/                        # 仅存放跨页面纯 UI/会话壳状态（侧栏折叠、主题、当前组织/租户上下文）
│   └── features/<domain>/             # 业务功能切片（与 L4/L5 能力模块 1:1 对齐）
│       ├── index.ts                   # 唯一对外出口
│       ├── types.ts                   # 契约类型定义（优先从后端 OpenAPI / 共享契约生成，禁手写漂移）
│       ├── api.ts                     # 【逻辑/契约层】仅调用 shared/api-client，零 UI 依赖
│       ├── composables/               # 【状态/交互逻辑层】TanStack Query for Vue 或统一异步请求 composable
│       ├── components/                # 【纯 UI 展示层】只接收 props/emits 或调用本切片 composables，严禁直接调 api-client/axios/fetch
│       └── <Page>.vue                 # 页面装配与布局（<script setup lang="ts">）
├── .dependency-cruiser.cjs            # P0 脚手架必配架构依赖门禁
└── vite.config.ts
```

### 6.2 `dependency-cruiser` 强制门禁规则集

| 规则 ID | 拦截条件 |
| --- | --- |
| `no-circular` | `src/features/`、`src/shared/`、`src/stores/` 零循环依赖 |
| `vue-feature-isolation` | `features/<A>` 严禁跨入 `features/<B>` 内部文件，仅允许通过 `features/<B>/index.ts` 导入 |
| `vue-components-no-fetch` | `features/*/components/**` 与 `*.vue` 展示组件严禁直接导入 `shared/api-client`、`axios` 或调用 `fetch`，数据访问必须经本切片 `composables/` 或 `api.ts` |
| `stores-no-feature-import` | 全局 `stores/` 严禁反向导入具体业务 `features/*`，防止全局状态污染与循环引用 |

### 6.3 校验命令模板、严禁项与信创条款

```yaml
verify_commands:
  arch_gate: "pnpm run check:arch"
  typecheck: "pnpm exec vue-tsc --noEmit"
  lint: "pnpm run lint"
  unit_test: "pnpm run test"
  build: "pnpm run build"
```

- **状态分家铁律**：服务端业务列表与详情状态使用 TanStack Query for Vue（或带缓存失效策略的请求 `composables`）管理；Pinia 严禁用来全量囤积后端分页列表数据导致多页签脏读。
- **严禁项**：新项目与新模块严禁使用 Vue 2 Options API（统一 `<script setup lang="ts">`）、严禁关闭 `vue-tsc` 类型校验、严禁在模板中拼接未转义 HTML（`v-html` 必须经消毒函数并在 `S3-03` 重点审计）。
- **信创开关条款（仅 `xinchuang_enabled: true` 生效）**：在 `package.json` 显式声明 `browserslist` 兼容国产信创浏览器内核基线版本，并在 Vite 构建配置开启对应目标转译（如 `@vitejs/plugin-legacy` 若确需兼容较旧内核），禁止引入依赖非标浏览器特性的第三方组件。

---

## 7. Orbyt `ProjectWorkspace` 校验命令标准配置示例

> T3 项目在 P0 脚手架初始化完毕后，须将下述结构化配置写入 Orbyt `ProjectWorkspace.verify_commands`；后续每一条 P1 业务任务的 `TaskBrief` 将自动继承对应仓库的确定性校验命令，确保端侧研发 Agent 交卷前自动全量自检：

```yaml
project_workspace_verify_example:
  backend_repo:
    stack_profile: "java-spring-boot"    # 可选: ts-node | java-spring-boot | go-service
    workdir: "services/procurement-core"
    commands:
      - name: "compile"
        cmd: "mvn -B test-compile"
      - name: "arch_gate"
        cmd: "mvn -B test -Dtest=ArchitectureRulesTest"
      - name: "lint"
        cmd: "mvn -B checkstyle:check spotbugs:check"
      - name: "unit_test"
        cmd: "mvn -B test"
  frontend_repo:
    stack_profile: "vue3-ts"             # 可选: ts-react | vue3-ts
    workdir: "apps/procurement-web"
    commands:
      - name: "arch_gate"
        cmd: "pnpm run check:arch"
      - name: "typecheck"
        cmd: "pnpm exec vue-tsc --noEmit"
      - name: "lint"
        cmd: "pnpm run lint"
      - name: "unit_test"
        cmd: "pnpm run test"
```
