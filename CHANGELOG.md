# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2026-12-04] - 2026-12-04

### Features
- Add floating back-to-top button and live total song counters (`0d6f59f`)
- Light-first dual themes, fair round-robin queue, wishlist, ChordPro transposer, and stage sheet companion (`7411a9a`)
- Dual-surface themes, hairline lists, collapsible observability strip, and bottom-sheet flows (`b4b9924`)
- Add web session auth, song CRUD/keyNote teleprompter, tri-lingual UI, Docker/Traefik deploy, and tests (`6988df7`)

### Fixes
- Clear mobile Stage Companion thumb bar behind back-to-top button (`a217edc`)
- Match queued songs by songId with title fallback for inline catalog badges (`ca070ab`)
- Bust WeChat/Safari asset cache via ?v= and surface live queue badges above the fold (`5bbce2b`)
- Stack stage header title/badge cleanly, dedupe BPM suffix, and remove anchor button underlines (`c711bed`)

### Improvements
- 界面重做：舞台夜风格，渐变标题、跳动均衡器、分类彩色标签与玻璃拟态卡片 (`fe3ed10`)
- 观众端加打赏卡片：服务器放 data/tip.png 即开启，不放自动隐藏 (`6669af4`)
- Provision: 把 pm2 软链进 /usr/local/bin，非 root 部署才能找到它 (`58d8ed8`)
- 补齐云服务器部署工具链与 GitHub 推送说明 (`bab4988`)
- 扫码点歌 H5：观众端 + 主持人控制台 (`6398f01`)
