# prediction-markets-mcp

**零 API Key、纯 HTTP 的 Polymarket & Kalshi 预测市场 CLI、ESM SDK 与本地 Stdio MCP Server —— 内置统一 L2 订单簿深度、`$1,000` 滑点模拟与确定性跨所套利雷达。**

[![npm version](https://img.shields.io/npm/v/%40buffq%2Fprediction-markets-mcp.svg)](https://www.npmjs.com/package/@buffq/prediction-markets-mcp)
[![CI](https://github.com/buffq/prediction-markets-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/buffq/prediction-markets-mcp/actions/workflows/ci.yml)
[![Node >=20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-buffq-prediction-markets-mcp-a0146aec/badge.svg)](https://www.tensorblock.co/mcp/servers/github-buffq-prediction-markets-mcp-a0146aec)

[English](./README.md) | [简体中文](./README_CN.md)

直连官方公开 **Polymarket（Gamma + CLOB）** 与 **Kalshi（Trade API v2）** JSON 接口，**无需 API Key、无需无头浏览器**，运行时仅依赖 1 个轻量包（`zod`），内存峰值 `< 100 MB`。

## 核心特性

- **原生兼容 2026 最新接口格式**：完整解析 Kalshi v2 定点美元字段（`_dollars`）与定点合约量字段（`_fp`），默认自动携带 `mve_filter=exclude` 过滤高噪点多腿体育串关（`KXMVE...`）；同时安全解析 Polymarket JSON 字符串数组格式的 `outcomes` / `outcomePrices` / `clobTokenIds`。
- **统一 L2 订单簿与微结构分析**：自动将 Kalshi `orderbook_fp.no_dollars` 中的 NO 买单换算为可执行 YES 卖单（`1 - p`），按严格降序买盘/升序卖盘对齐 Polymarket CLOB，输出基点点差（`spreadBps`）、前 5 档美元深度及 `$1,000` 市价单 VWAP 滑点与成交率。
- **零 LLM 确定性跨所套利雷达**：基于实体词典、数值阈值（`$100k`、`25 bps`、`3.5%`）、日期锚点与严格防误报冲突拦截（年份/月份/阈值/方向冲突强制清零），双向计算 `买 Poly YES + 买 Kalshi NO` 与 `买 Kalshi YES + 买 Poly NO` 套利边际（`EXECUTABLE_ARB` / `PRICE_DIVERGENCE` / `ALIGNED`）。

## 快速上手

```bash
# 查看 Polymarket & Kalshi 热门事件
npx -y @buffq/prediction-markets-mcp trending --limit 10 --format table

# 搜索跨平台市场
npx -y @buffq/prediction-markets-mcp search "Fed" --platforms polymarket,kalshi --format markdown

# 查询统一 L2 订单簿深度与 $1,000 滑点
npx -y @buffq/prediction-markets-mcp orderbook KXELONMARS-99 --venue kalshi --format table

# 扫描 Polymarket <-> Kalshi 跨所价差与套利信号
npx -y @buffq/prediction-markets-mcp spreads --min-confidence 0.45 --format table
```

## Claude Desktop / Cursor / Antigravity MCP 配置

```json
{
  "mcpServers": {
    "prediction-markets": {
      "command": "npx",
      "args": ["-y", "@buffq/prediction-markets-mcp", "serve"]
    }
  }
}
```

共暴露 5 个只读量化工具：`search_prediction_markets`、`list_trending_events`、`get_market_detail`、`get_orderbook_depth`、`find_cross_venue_spreads`。

## 需要云端定时监控、概率异动增量告警与批量数据集？

欢迎使用托管版 Apify Actor：[**ClearBid Polymarket & Kalshi Prediction Markets Scraper (+ Arbitrage)**](https://apify.com/clearbid-data/polymarket-kalshi-prediction-markets-scraper)（256 MB 内存、`$0.80 / 1,000` 条、内置跨运行概率变动增量告警与 n8n 工作流模板）。

## 开源协议

MIT © [buffq / ClearBid Data](./LICENSE)
