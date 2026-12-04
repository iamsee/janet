# 安全策略

## 报告漏洞

不要开公开 issue。发邮件到 `security@<your-domain>`，或在 GitHub 用 Private vulnerability reporting。

请附：影响版本、复现步骤、影响范围（能否未授权访问 / 能否读写他人数据）。
48 小时内回复，修复后在 CHANGELOG 里致谢（除非你要求匿名）。

## 部署者须知

这是一个**单用户 / 小团队自托管**应用，不是多租户 SaaS。

- `AUTH_MODE=local` 时**没有登录**。直接暴露公网等于把媒体库和学习记录交给所有人。
  公网访问请加一层反向代理认证（Basic Auth / OAuth2 Proxy / Cloudflare Access）。
- 多用户请用 `AUTH_MODE=logto` 并自行管理账号。
- `library/` 的路径白名单由 `LIBRARY_ROOT` + `EXTRA_ROOTS` 决定，不要把 `/` 配进去。
- 上传接口受 `client_max_body_size` 与磁盘配额约束，公网部署请设上限。

## 仓库里不会出现的东西

- 任何 API key、数据库口令、OIDC secret、签名文件
- 个人域名与内网地址作为**运行时默认值**（只出现在文档示例里）
- 用户上传的媒体与字幕

如果发现上述内容被提交，请按上面的渠道报告。

## 依赖

`npm audit` 在 CI 里跑；高危漏洞 7 天内修，无法修的写进 issue 并说明缓解措施。
