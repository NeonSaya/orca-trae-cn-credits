# TRAE CN 积分

在 Orca 底栏查看 TRAE CN 个人账号的剩余积分。点开侧栏，可以分开看会员额度和奖励积分，找到最先到期的一笔，也能查最近的消耗记录。

**Windows 社区插件，由 [NeonSaya](https://github.com/NeonSaya) 独立维护。** 与 TRAE、Orca 官方均无隶属或背书关系。

![TRAE CN 积分功能示意，图中为示例数据](assets/cover.png)

## 安装

需要 Windows 桌面版 Orca 1.4.300 或更新版本，以及按默认路径安装的 [TRAE CN CLI](https://docs.trae.cn/cli_get-started-with-trae-cli)。仅支持个人账号。开发时使用 Orca 1.4.327 和 TRAE CLI 0.228.0。

1. 在终端运行 `trae-cli login` 登录。已有登录可以用 `trae-cli login status` 确认。
2. 在 Orca 的「设置 → 插件」里安装，仓库填 `NeonSaya/orca-trae-cn-credits`。也可用以下命令安装指定版本。

   ```powershell
   orca plugin install NeonSaya/orca-trae-cn-credits@v1.0.0 --json
   ```

3. 检查来源、权限及代码，愿意授予访问权限时确认。通过命令行安装会先返回 `approval_required`，按该次 Orca 给出的命令确认即可。
4. 点击底栏机器人图标或右侧的 TRAE 标志。首次查询需要几秒。

插件从 `%LOCALAPPDATA%\Programs\TraeCLI\bin\traex.exe` 启动 CLI。使用 GitHub 或目录安装时，插件标识为 `neonsaya.trae-cn-credits`。从本地文件夹安装的副本标识为 `local.trae-cn-credits`，配置互相独立。请勿同时启用两个副本的自动签到。

## 如何看懂额度

- **总余额**以 CLI 当前登录的个人账号为准。默认每 10 分钟更新一次，可选择手动刷新。低余额提示默认在不足 100 积分时变黄，不足 50 时变红。阈值设为 0 可关闭。
- **本期会员剩余**仅指当前订阅。总余额还可以包括签到、邀请等奖励和增购积分。两种比例分开显示。绿条表示已用，数字显示已用量、总额、剩余量和剩余比例。无总额时不推算。
- **奖励明细**按到期时间从晚到早排列，每页 5 笔。概览单独标注有余额的积分包中最近到期的一笔。同一时刻到期的积分合并计算。
- **消耗记录**在打开明细时查询最近 30 天中的最近 5 条会话汇总。另有本次运行中最近 5 次余额净变化，可能包含消费、赠送或到期。余额变化不会写入文件。

## 可选的官网授权和签到

只看余额、会员档位和会员周期，无需额外授权。查询总额度、积分包、会话消耗和签到状态，需要在这台电脑上登录过 TRAE CN 桌面客户端并完成独立的浏览器授权。

1. 在插件里点浏览器授权按钮，确认网址为 `www.trae.cn`，选择与 CLI 相同的个人账号。授权窗口有效期 5 分钟。不要把回调链接、令牌或验证码发给任何人。
2. 完成后回到 Orca。授权会查询状态，**不会直接领取奖励**。可以手动签到，也可自行开启自动签到。
3. 自动签到默认关闭。开启后默认从北京时间 08:00 开始检查。Orca 在当天晚些时候启动也能补签。TRAE CN 客户端可以关闭，完全退出 Orca 或关机时不执行。
4. 只有确认今日未签、账号和设备均匹配、加密存储可用，才会提交。提交前记录当天尝试，同一插件副本内不会因重启、超时或同日重新授权而重复提交。结果未确认时请同步状态或到官网核对。
5. 关闭积分自动刷新时，启动、手动操作和主动开启的自动签到仍会执行必要的核对。在面板解除授权会关闭自动签到、清除插件保存的授权信息，不会注销 CLI。

使用的是社区验证过的 TRAE CN 客户端接口，服务端可能调整或停用。活动资格、实际到账和有效期以 [TRAE 官方规则](https://docs.trae.cn/ide_plans-and-billing) 为准。本插件免费，无须单独付费。

## 权限与个人信息

这是 `trusted-worker` 插件，在本机以当前用户权限运行。Orca 声明的两项能力是 `settings:own` 和 `secrets:own`。它们用于保存本插件的设置和加密授权，**不构成对本地代码的系统沙箱**。

| 功能 | 访问范围 |
| --- | --- |
| 查询余额 | 子进程经标准输入输出调用 TRAE CLI 的 `account/read`、`account/plan/read` 和 `account/rateLimits/read`。CLI 自行使用已有登录。插件不发模型提示，不读对话文件。 |
| 打开面板 | 调用本机 Orca CLI 的 `plugin open`，目标仅限本插件的面板。 |
| 官网授权 | Windows 默认浏览器访问 `https://www.trae.cn/authorization`。仅在你发起授权期间监听本机回环地址 `127.0.0.1` 的临时端口，使用 PKCE 交换一次性授权码。 |
| 设备与接口 | 授权及授权后的同步、续期等会读取 `%APPDATA%\Trae CN\machineid` 和 `ahanet\tt_net_config.config` 中的设备标识。官网授权可能携带设备、机器标识及系统版本。凭据交换与用量、签到请求仅发往 `https://api.trae.cn`，其中可能携带这些标识、授权信息、查询日期或插件生成的公钥。 |
| 保存与删除 | 凭据、账号绑定和插件生成的密钥由 Orca 加密保存。解除授权后只保留当天防重所需的日期和账号摘要，换日后下次访问记录时清理。可从 Orca「设置 → 插件」卸载并清除插件数据。 |

无遥测，无第三方中转，无独立常驻服务或系统计划任务。不读取浏览器 Cookie、桌面端登录令牌或已有设备私钥。网络失败时可能显示上次查询的余额并标记为缓存。账号不一致时请先检查 CLI 登录，再解除旧授权、重新连接。

## 开发与验证

Orca 原生加载 TypeScript 和 TSX，无需打包。发布包没有第三方运行时依赖。开发检查需要 Node.js 22 或更新版本、npm 和 Orca CLI。

```powershell
orca plugin types . --json
npm ci --ignore-scripts
npm run types
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

单元测试使用虚构账号和模拟接口，不会领取真实奖励。Orca 的本地面板检查会执行插件代码，请仅检查你信任的源码。反馈问题时请遮盖昵称、账号、用量、设备标识和登录链接。

## 许可与参考

[MIT](LICENSE) · Copyright (c) 2026 NeonSaya。第三方许可和图标来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。TRAE 名称与标志用于标识兼容的服务，相关商标归原权利人所有。

- [WorkBuddy 积分](https://github.com/CodeYouzi/orca-workbuddy-credits) 的进度条、分组和分页交互。
- [Lobe Icons](https://icons.lobehub.com/components/trae/) 的 TRAE 图标。
- [AICreditPunch](https://github.com/huxc573/AICreditPunch)、[workbuddy-trae-checkin](https://github.com/ggzhzc/workbuddy-trae-checkin) 的签到协议资料。
- [CodexBar](https://github.com/steipete/CodexBar/blob/main/docs/traecn.md)、[TraeWorkAssistant](https://github.com/smart-open/TraeWorkAssistant) 的 TRAE CN 积分与用量字段。
