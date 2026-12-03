'use strict';

(function (global) {
  var STORAGE_KEY = 'sr_lang';
  var SUPPORTED = ['zh', 'en', 'ja'];

  var TAG_LABELS = {
    zh: { '民谣': '民谣', '流行': '流行', '摇滚': '摇滚', '英文': '英文' },
    en: { '民谣': 'Folk', '流行': 'Pop', '摇滚': 'Rock', '英文': 'English' },
    ja: { '民谣': 'フォーク', '流行': 'ポップ', '摇滚': 'ロック', '英文': '洋楽' },
  };

  var DICT = {
    zh: {
      htmlLang: 'zh-CN',
      pageTitleAudience: '现场点歌',
      pageTitleHost: '主持人控制台',
      brandAudience: '现场点歌',
      brandHost: '主持人控制台',
      // Theme
      themeToggleLight: '切换到日光浅色',
      themeToggleDark: '切换到舞台暗色',
      fieldDefaultTheme: '默认界面主题',
      themeDark: '暗色舞台',
      themeLight: '大理日光',
      themeSystem: '跟随系统',
      // Live strip & audience
      nowPlayingLabel: '正在演唱',
      nowIdleOpen: '空闲，点完即唱',
      nowIdlePaused: '暂缓点歌',
      requestedBy: '{name} 点唱',
      openBadge: '开放中',
      closedBadge: '已暂停',
      waitAhead: '排队 {n} 首',
      waitNone: '空闲，点完即唱',
      connected: '实时',
      reconnecting: '重连中',
      disconnected: '断开',
      invalidKeyStatus: '未登录',
      myRequests: '我点的歌',
      statusPlaying: '正在演唱',
      statusWaiting: '排队第 {n} 位',
      repertoire: '今日歌单',
      searchPlaceholder: '搜歌名或原唱',
      filterAll: '全部',
      actionPick: '点歌',
      actionPicked: '已点',
      actionPlaying: '演唱中',
      noSongsFound: '无匹配曲目',
      tipTitle: '喜欢这首歌，请歌手喝一杯',
      tipNote: '长按识别或截图扫码打赏',
      footerAudience: '按序演唱 · 每人最多 {n} 首',
      sheetTitle: '点这首歌',
      nickLabel: '称呼',
      nickPlaceholder: '留空匿名',
      msgLabel: '留言',
      msgPlaceholder: '选填，写一句话或送给某人',
      cancel: '取消',
      confirmRequest: '提交点歌',
      submitting: '提交中',
      postReqTipTitle: '已入队 · 第 {n} 位',
      btnDone: '完成',
      toastPaused: '当前暂停点歌，稍后再试',
      toastQueued: '已入队 · 第 {n} 位',
      toastRequestFailed: '点歌失败，请重试',
      toastNetworkErr: '网络波动，请重试',
      // Login Gate & Session
      gateTitle: '登录控制台',
      gateHint: '输入密钥进入控制台',
      gateUserLabel: '账号',
      gatePassLabel: '主持人密钥',
      gatePlaceholder: '输入密钥',
      gateEnter: '登录',
      gateMissingKey: '请输入密钥',
      gateBadKey: '密钥不正确',
      logoutBtn: '退出',
      toastLoggedOut: '已退出',
      // Observability & Actions
      obsExpand: '展开运行状态',
      obsCollapse: '收起运行状态',
      obsClientsShort: '{n}人',
      obsQueueShort: '队列 {n}',
      statListeners: '在线连接',
      statSongs: '可点曲目',
      statQueue: '排队待唱',
      statTip: '打赏码',
      tipStatusOn: '已配置',
      tipStatusOff: '未配置',
      healthChecking: '检测中',
      healthOk: '200 OK',
      healthErr: '异常',
      healthUptime: '运行 {t}',
      healthProbeBtn: '检测健康',
      simRequestBtn: '模拟点歌',
      toastSimSent: '已模拟点歌：{title}',
      // Tabs
      tabQueue: '队列',
      tabSongs: '歌单',
      tabSettings: '设置',
      tabQr: '二维码',
      // Queue
      sectionPlaying: '正在演唱',
      sectionWaiting: '待唱队列',
      sectionFinished: '已结束',
      clearDone: '清空已结束',
      clearAll: '清空全部',
      confirmClearAll: '确定清空全部队列？',
      emptyPlaying: '暂未开唱',
      emptyWaiting: '队列为空',
      emptyDone: '暂无记录',
      actDone: '唱完了',
      actRequeue: '放回',
      actPlay: '开始唱',
      actTop: '置顶',
      actSkip: '跳过',
      actDelete: '删除',
      skippedTag: '已跳过',
      songCountUnit: '{n} 首',
      // Song Manager
      songSearchPlaceholder: '搜歌名、原唱或调式',
      visAll: '全部',
      visEnabled: '可点',
      visHidden: '已隐藏',
      btnNewSong: '新增',
      btnBatchImport: '导入',
      btnExportJson: '备份',
      addSongTitle: '新增曲目',
      editSongTitle: '编辑曲目',
      fieldTitle: '歌名',
      fieldTitlePh: '输入歌名',
      fieldArtist: '原唱',
      fieldArtistPh: '选填',
      fieldTag: '分类',
      fieldTagPh: '民谣',
      fieldKeyNote: '调式与变调夹',
      fieldKeyNotePh: '仅主持人可见，如 G调 · Capo 2',
      fieldEnabledLabel: '观众可点',
      addSongBtn: '加入歌单',
      saveSongBtn: '保存修改',
      btnDeleteSong: '删除曲目',
      confirmDeleteSong: '确定删除《{title}》？',
      currentSongs: '曲目列表',
      emptySongs: '无匹配曲目',
      badgeHidden: '已隐藏',
      toastTitleRequired: '歌名不能为空',
      toastSongAdded: '已加入歌单',
      toastSongUpdated: '曲目已更新',
      toastSongDeleted: '已删除曲目',
      toastSongHidden: '已对观众隐藏',
      toastSongShown: '已对观众开放',
      toastExported: '已导出备份',
      toastActionFailed: '操作失败',
      // Batch Import
      importTitle: '批量导入',
      importHint: '每行一首：歌名 - 原唱 | 分类 | 调式备注',
      importPlaceholder: '老男孩 - 筷子兄弟 | 民谣 | C调 · Capo 0\nApologize - OneRepublic | 英文 | Am · Capo 3',
      importSubmit: '合并导入',
      toastImportEmpty: '请输入至少一行曲目',
      toastImportDone: '新增 {added} · 更新 {updated}',
      // Stage Settings & Tip
      acceptTitle: '开放点歌',
      acceptHintOn: '观众可扫码点歌',
      acceptHintOff: '已暂停接收新请求',
      stageSettingsTitle: '现场配置',
      fieldStageName: '舞台名称',
      fieldStageNamePh: '留空使用默认名称',
      fieldTipPrompt: '打赏引导语',
      fieldTipPromptPh: '留空使用默认文案',
      fieldMaxPending: '每人最多同时排几首',
      saveSettingsBtn: '保存设置',
      toastSettingsSaved: '设置已同步',
      tipMgrTitle: '打赏收款码',
      tipMgrDesc: '支持 PNG / JPEG / WebP，最大 2MB',
      tipUploadBtn: '上传收款码',
      tipReplaceBtn: '更换收款码',
      tipRemoveBtn: '移除',
      tipEmpty: '未上传收款码',
      toastTipUploaded: '打赏码已更新',
      toastTipRemoved: '打赏码已移除',
      toastTipTooLarge: '图片超过 2MB 限制',
      toastTipBadType: '仅支持 PNG / JPEG / WebP',
      // QR
      qrAudienceTitle: '观众点歌码',
      qrHostTitle: '控制台登录码',
      qrLoading: '生成中',
      qrUnavailable: '二维码不可用',
      copyUrl: '复制链接',
      downloadQr: '下载图片',
      qrHostWarn: '含主持人密钥，仅限本人使用，切勿展示给观众。',
      toastCopied: '已复制',
      toastCopyFailed: '复制失败',
      toastQrPending: '二维码加载中',
      // Time
      agoSec: '{n}秒前',
      agoMin: '{n}分钟前',
      agoHour: '{n}小时前',
      uptimeSec: '{n}秒',
      uptimeMin: '{m}分{s}秒',
      uptimeHour: '{h}时{m}分',
      errCodes: {
        paused: '当前暂停点歌，稍后再试',
        missing_client_id: '连接异常，请刷新重试',
        song_not_found: '该曲目不在今日歌单中',
        already_requested: '这首歌已点过',
        max_pending: '已达单人排队上限',
        queue_full: '队列已满，稍后再试',
        invalid_key: '密钥不正确',
        title_required: '歌名不能为空',
        import_empty: '未解析到有效曲目',
        tip_too_large: '图片超过 2MB 限制',
        tip_invalid_format: '仅支持 PNG / JPEG / WebP',
      },
    },
    en: {
      htmlLang: 'en',
      pageTitleAudience: 'Song Request',
      pageTitleHost: 'Host Console',
      brandAudience: 'Song Request',
      brandHost: 'Host Console',
      // Theme
      themeToggleLight: 'Switch to Daylight theme',
      themeToggleDark: 'Switch to Dark Stage theme',
      fieldDefaultTheme: 'Default Theme',
      themeDark: 'Dark Stage',
      themeLight: 'Daylight',
      themeSystem: 'System',
      // Live strip & audience
      nowPlayingLabel: 'Now Playing',
      nowIdleOpen: 'No wait · up next',
      nowIdlePaused: 'Requests paused',
      requestedBy: 'by {name}',
      openBadge: 'Open',
      closedBadge: 'Paused',
      waitAhead: '{n} waiting',
      waitNone: 'No wait · up next',
      connected: 'Live',
      reconnecting: 'Reconnecting',
      disconnected: 'Offline',
      invalidKeyStatus: 'Signed out',
      myRequests: 'My Requests',
      statusPlaying: 'Playing now',
      statusWaiting: 'Position #{n}',
      repertoire: 'Setlist',
      searchPlaceholder: 'Search song or artist',
      filterAll: 'All',
      actionPick: 'Request',
      actionPicked: 'Queued',
      actionPlaying: 'Playing',
      noSongsFound: 'No matching songs',
      tipTitle: 'Enjoying the set? Tip the singer',
      tipNote: 'Long-press or save to scan QR',
      footerAudience: 'Queue order · max {n} active per guest',
      sheetTitle: 'Request Song',
      nickLabel: 'Name',
      nickPlaceholder: 'Optional',
      msgLabel: 'Note',
      msgPlaceholder: 'Optional dedication or note',
      cancel: 'Cancel',
      confirmRequest: 'Submit Request',
      submitting: 'Sending',
      postReqTipTitle: 'Queued · Position #{n}',
      btnDone: 'Done',
      toastPaused: 'Requests are currently paused',
      toastQueued: 'Queued at #{n}',
      toastRequestFailed: 'Could not submit request',
      toastNetworkErr: 'Network error',
      // Login Gate & Session
      gateTitle: 'Host Sign In',
      gateHint: 'Enter your host key to continue',
      gateUserLabel: 'Account',
      gatePassLabel: 'Host Key',
      gatePlaceholder: 'Enter key',
      gateEnter: 'Sign In',
      gateMissingKey: 'Enter your host key',
      gateBadKey: 'Invalid host key',
      logoutBtn: 'Sign Out',
      toastLoggedOut: 'Signed out',
      // Observability & Actions
      obsExpand: 'Expand live diagnostics',
      obsCollapse: 'Collapse live diagnostics',
      obsClientsShort: '{n} live',
      obsQueueShort: 'Queue {n}',
      statListeners: 'Connected',
      statSongs: 'Active Songs',
      statQueue: 'In Queue',
      statTip: 'Tip QR',
      tipStatusOn: 'Active',
      tipStatusOff: 'None',
      healthChecking: 'Checking',
      healthOk: '200 OK',
      healthErr: 'Degraded',
      healthUptime: 'Up {t}',
      healthProbeBtn: 'Check Health',
      simRequestBtn: 'Test Request',
      toastSimSent: 'Simulated: {title}',
      // Tabs
      tabQueue: 'Queue',
      tabSongs: 'Songs',
      tabSettings: 'Settings',
      tabQr: 'QR',
      // Queue
      sectionPlaying: 'Now Playing',
      sectionWaiting: 'Up Next',
      sectionFinished: 'Completed',
      clearDone: 'Clear Done',
      clearAll: 'Clear All',
      confirmClearAll: 'Clear the entire queue?',
      emptyPlaying: 'Nothing playing',
      emptyWaiting: 'Queue is empty',
      emptyDone: 'No history yet',
      actDone: 'Done',
      actRequeue: 'Requeue',
      actPlay: 'Play',
      actTop: 'Pin',
      actSkip: 'Skip',
      actDelete: 'Remove',
      skippedTag: 'Skipped',
      songCountUnit: '{n} songs',
      // Song Manager
      songSearchPlaceholder: 'Search title, artist, or key',
      visAll: 'All',
      visEnabled: 'Visible',
      visHidden: 'Hidden',
      btnNewSong: 'Add',
      btnBatchImport: 'Import',
      btnExportJson: 'Backup',
      addSongTitle: 'Add Song',
      editSongTitle: 'Edit Song',
      fieldTitle: 'Title',
      fieldTitlePh: 'Song title',
      fieldArtist: 'Artist',
      fieldArtistPh: 'Optional',
      fieldTag: 'Genre',
      fieldTagPh: 'Folk',
      fieldKeyNote: 'Key & Capo',
      fieldKeyNotePh: 'Host-only, e.g. G · Capo 2',
      fieldEnabledLabel: 'Visible to audience',
      addSongBtn: 'Add Song',
      saveSongBtn: 'Save Changes',
      btnDeleteSong: 'Delete Song',
      confirmDeleteSong: 'Delete "{title}"?',
      currentSongs: 'Setlist',
      emptySongs: 'No matching songs',
      badgeHidden: 'Hidden',
      toastTitleRequired: 'Title is required',
      toastSongAdded: 'Song added',
      toastSongUpdated: 'Song updated',
      toastSongDeleted: 'Song deleted',
      toastSongHidden: 'Hidden from audience',
      toastSongShown: 'Visible to audience',
      toastExported: 'Backup exported',
      toastActionFailed: 'Action failed',
      // Batch Import
      importTitle: 'Batch Import',
      importHint: 'One per line: Title - Artist | Genre | Key Note',
      importPlaceholder: 'Apologize - OneRepublic | English | Am · Capo 3\nSomeone You Loved - Lewis Capaldi | English | C · Capo 1',
      importSubmit: 'Merge Import',
      toastImportEmpty: 'Enter at least one line',
      toastImportDone: 'Added {added} · Updated {updated}',
      // Stage Settings & Tip
      acceptTitle: 'Accept Requests',
      acceptHintOn: 'Audience can scan and request',
      acceptHintOff: 'New requests paused',
      stageSettingsTitle: 'Stage Config',
      fieldStageName: 'Stage Name',
      fieldStageNamePh: 'Default if blank',
      fieldTipPrompt: 'Tip Prompt',
      fieldTipPromptPh: 'Default if blank',
      fieldMaxPending: 'Max Active per Guest',
      saveSettingsBtn: 'Save Settings',
      toastSettingsSaved: 'Settings saved',
      tipMgrTitle: 'Tip QR Code',
      tipMgrDesc: 'PNG / JPEG / WebP up to 2MB',
      tipUploadBtn: 'Upload QR',
      tipReplaceBtn: 'Replace QR',
      tipRemoveBtn: 'Remove',
      tipEmpty: 'No tip QR set',
      toastTipUploaded: 'Tip QR updated',
      toastTipRemoved: 'Tip QR removed',
      toastTipTooLarge: 'Image exceeds 2MB',
      toastTipBadType: 'PNG / JPEG / WebP only',
      // QR
      qrAudienceTitle: 'Audience QR',
      qrHostTitle: 'Host Login QR',
      qrLoading: 'Generating',
      qrUnavailable: 'QR unavailable',
      copyUrl: 'Copy Link',
      downloadQr: 'Download',
      qrHostWarn: 'Includes your host key. Keep private.',
      toastCopied: 'Copied',
      toastCopyFailed: 'Copy failed',
      toastQrPending: 'QR loading',
      // Time
      agoSec: '{n}s ago',
      agoMin: '{n}m ago',
      agoHour: '{n}h ago',
      uptimeSec: '{n}s',
      uptimeMin: '{m}m {s}s',
      uptimeHour: '{h}h {m}m',
      errCodes: {
        paused: 'Requests are currently paused',
        missing_client_id: 'Refresh and try again',
        song_not_found: 'Not in today’s setlist',
        already_requested: 'Already requested',
        max_pending: 'Request limit reached',
        queue_full: 'Queue is full',
        invalid_key: 'Invalid host key',
        title_required: 'Title is required',
        import_empty: 'No valid songs found',
        tip_too_large: 'Image exceeds 2MB',
        tip_invalid_format: 'PNG / JPEG / WebP only',
      },
    },
    ja: {
      htmlLang: 'ja',
      pageTitleAudience: '曲リクエスト',
      pageTitleHost: 'ホスト管理',
      brandAudience: '曲リクエスト',
      brandHost: 'ホスト管理',
      // Theme
      themeToggleLight: 'ライトテーマに切替',
      themeToggleDark: 'ダークテーマに切替',
      fieldDefaultTheme: '標準テーマ',
      themeDark: 'ダーク',
      themeLight: 'デイライト',
      themeSystem: 'システム',
      // Live strip & audience
      nowPlayingLabel: '演奏中',
      nowIdleOpen: '待ちなし・すぐ演奏',
      nowIdlePaused: '受付一時停止',
      requestedBy: '{name}',
      openBadge: '受付中',
      closedBadge: '停止中',
      waitAhead: '待ち {n} 曲',
      waitNone: '待ちなし・すぐ演奏',
      connected: '接続中',
      reconnecting: '再接続中',
      disconnected: '切断',
      invalidKeyStatus: '未ログイン',
      myRequests: '自分の予約',
      statusPlaying: '演奏中',
      statusWaiting: '{n} 番目',
      repertoire: '本日の曲目',
      searchPlaceholder: '曲名・アーティスト検索',
      filterAll: 'すべて',
      actionPick: '予約',
      actionPicked: '予約済',
      actionPlaying: '演奏中',
      noSongsFound: '該当する曲がありません',
      tipTitle: '気に入ったらチップで応援',
      tipNote: '長押しまたは保存してスキャン',
      footerAudience: '順番に演奏 · 同時 {n} 曲まで',
      sheetTitle: '曲を予約',
      nickLabel: 'お名前',
      nickPlaceholder: '任意・匿名可',
      msgLabel: 'メッセージ',
      msgPlaceholder: '任意・ひとこと添える場合',
      cancel: 'キャンセル',
      confirmRequest: '予約を送信',
      submitting: '送信中',
      postReqTipTitle: '予約完了 · {n} 番目',
      btnDone: '閉じる',
      toastPaused: '現在受付を一時停止中です',
      toastQueued: '予約しました · {n} 番目',
      toastRequestFailed: '送信に失敗しました',
      toastNetworkErr: '通信エラーが発生しました',
      // Login Gate & Session
      gateTitle: 'ホストログイン',
      gateHint: 'ホストキーを入力してください',
      gateUserLabel: 'アカウント',
      gatePassLabel: 'ホストキー',
      gatePlaceholder: 'キーを入力',
      gateEnter: 'ログイン',
      gateMissingKey: 'キーを入力してください',
      gateBadKey: 'キーが正しくありません',
      logoutBtn: 'ログアウト',
      toastLoggedOut: 'ログアウトしました',
      // Observability & Actions
      obsExpand: '稼働状況を開く',
      obsCollapse: '稼働状況を閉じる',
      obsClientsShort: '{n}人',
      obsQueueShort: '待ち {n}',
      statListeners: '接続数',
      statSongs: '公開曲目',
      statQueue: '待ち曲',
      statTip: '投げ銭QR',
      tipStatusOn: '設定済',
      tipStatusOff: '未設定',
      healthChecking: '確認中',
      healthOk: '200 OK',
      healthErr: '異常',
      healthUptime: '稼働 {t}',
      healthProbeBtn: 'ヘルス確認',
      simRequestBtn: '模擬予約',
      toastSimSent: 'テスト予約：{title}',
      // Tabs
      tabQueue: 'キュー',
      tabSongs: '曲目',
      tabSettings: '設定',
      tabQr: 'QR',
      // Queue
      sectionPlaying: '演奏中',
      sectionWaiting: '演奏待ち',
      sectionFinished: '完了・スキップ',
      clearDone: '完了を削除',
      clearAll: '全消去',
      confirmClearAll: 'すべての履歴を削除しますか？',
      emptyPlaying: '演奏中の曲なし',
      emptyWaiting: '待機中なし',
      emptyDone: '履歴なし',
      actDone: '完了',
      actRequeue: '戻す',
      actPlay: '演奏開始',
      actTop: '先頭へ',
      actSkip: 'スキップ',
      actDelete: '削除',
      skippedTag: 'スキップ',
      songCountUnit: '{n} 曲',
      // Song Manager
      songSearchPlaceholder: '曲名・歌手・キー検索',
      visAll: 'すべて',
      visEnabled: '公開中',
      visHidden: '非公開',
      btnNewSong: '追加',
      btnBatchImport: '取込',
      btnExportJson: '書出',
      addSongTitle: '曲を追加',
      editSongTitle: '曲を編集',
      fieldTitle: '曲名',
      fieldTitlePh: '曲名を入力',
      fieldArtist: 'アーティスト',
      fieldArtistPh: '任意',
      fieldTag: 'ジャンル',
      fieldTagPh: 'フォーク',
      fieldKeyNote: 'キー・カポ',
      fieldKeyNotePh: 'ホスト専用・例 G調 · Capo 2',
      fieldEnabledLabel: '観客に公開',
      addSongBtn: '追加する',
      saveSongBtn: '保存する',
      btnDeleteSong: '曲を削除',
      confirmDeleteSong: '「{title}」を削除しますか？',
      currentSongs: '登録曲目',
      emptySongs: '該当する曲がありません',
      badgeHidden: '非公開',
      toastTitleRequired: '曲名を入力してください',
      toastSongAdded: '曲を追加しました',
      toastSongUpdated: '更新しました',
      toastSongDeleted: '削除しました',
      toastSongHidden: '非公開にしました',
      toastSongShown: '公開にしました',
      toastExported: 'バックアップを保存しました',
      toastActionFailed: '操作に失敗しました',
      // Batch Import
      importTitle: '一括インポート',
      importHint: '1行1曲：曲名 - 歌手 | ジャンル | キーメモ',
      importPlaceholder: 'Apologize - OneRepublic | 洋楽 | Am · Capo 3\nSomeone You Loved - Lewis Capaldi | 洋楽 | C · Capo 1',
      importSubmit: '統合取込',
      toastImportEmpty: '1行以上入力してください',
      toastImportDone: '追加 {added} · 更新 {updated}',
      // Stage Settings & Tip
      acceptTitle: 'リクエスト受付',
      acceptHintOn: 'QRから予約可能',
      acceptHintOff: '新規受付を停止中',
      stageSettingsTitle: 'ステージ設定',
      fieldStageName: 'ステージ名',
      fieldStageNamePh: '空欄で標準名',
      fieldTipPrompt: '投げ銭案内文',
      fieldTipPromptPh: '空欄で標準文',
      fieldMaxPending: '同時予約上限',
      saveSettingsBtn: '設定を保存',
      toastSettingsSaved: '設定を保存しました',
      tipMgrTitle: '投げ銭QR',
      tipMgrDesc: 'PNG / JPEG / WebP（最大 2MB）',
      tipUploadBtn: 'QRアップロード',
      tipReplaceBtn: 'QRを変更',
      tipRemoveBtn: '削除',
      tipEmpty: '未設定',
      toastTipUploaded: '投げ銭QRを更新しました',
      toastTipRemoved: '投げ銭QRを削除しました',
      toastTipTooLarge: '2MBを超えています',
      toastTipBadType: 'PNG / JPEG / WebPのみ対応',
      // QR
      qrAudienceTitle: '観客用QR',
      qrHostTitle: 'ホスト管理QR',
      qrLoading: '生成中',
      qrUnavailable: 'QR利用不可',
      copyUrl: 'コピー',
      downloadQr: '保存',
      qrHostWarn: 'ホストキーを含みます。観客には見せないでください。',
      toastCopied: 'コピーしました',
      toastCopyFailed: 'コピー失敗',
      toastQrPending: '読み込み中',
      // Time
      agoSec: '{n}秒前',
      agoMin: '{n}分前',
      agoHour: '{n}時間前',
      uptimeSec: '{n}秒',
      uptimeMin: '{m}分{s}秒',
      uptimeHour: '{h}時間{m}分',
      errCodes: {
        paused: '現在受付を一時停止中です',
        missing_client_id: '再読み込みしてください',
        song_not_found: '本日の曲目にありません',
        already_requested: 'すでに予約済みです',
        max_pending: '同時予約の上限です',
        queue_full: 'キューが満員です',
        invalid_key: 'キーが正しくありません',
        title_required: '曲名を入力してください',
        import_empty: '有効な曲目がありません',
        tip_too_large: '2MBを超えています',
        tip_invalid_format: 'PNG / JPEG / WebPのみ対応',
      },
    },
  };

  function normalizeLang(v) {
    if (!v || typeof v !== 'string') return '';
    var s = v.trim().toLowerCase().slice(0, 2);
    return SUPPORTED.indexOf(s) !== -1 ? s : '';
  }

  function detectLang() {
    try {
      var q = normalizeLang(new URLSearchParams(global.location.search).get('lang'));
      if (q) {
        try { global.localStorage.setItem(STORAGE_KEY, q); } catch (_) {}
        return q;
      }
    } catch (_) {}
    try {
      var saved = normalizeLang(global.localStorage.getItem(STORAGE_KEY));
      if (saved) return saved;
    } catch (_) {}
    return 'zh';
  }

  var currentLang = detectLang();
  var listeners = [];

  function t(key, vars) {
    var table = DICT[currentLang] || DICT.zh;
    var val = table[key];
    if (val === undefined) val = DICT.zh[key] || key;
    if (typeof val !== 'string') return String(val);
    if (!vars) return val;
    return val.replace(/\{(\w+)\}/g, function (_, k) {
      return vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : '';
    });
  }

  function tagLabel(rawTag) {
    if (!rawTag) return '';
    var map = TAG_LABELS[currentLang] || TAG_LABELS.zh;
    return map[rawTag] || rawTag;
  }

  function errMessage(data, fallbackKey) {
    if (data && data.code) {
      var table = (DICT[currentLang] && DICT[currentLang].errCodes) || {};
      if (table[data.code]) return table[data.code];
    }
    return t(fallbackKey || 'toastActionFailed');
  }

  function timeAgo(ts) {
    var s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return t('agoSec', { n: s });
    if (s < 3600) return t('agoMin', { n: Math.floor(s / 60) });
    return t('agoHour', { n: Math.floor(s / 3600) });
  }

  function formatUptime(sec) {
    var n = Math.max(0, Number(sec) || 0);
    if (n < 60) return t('uptimeSec', { n: n });
    if (n < 3600) return t('uptimeMin', { m: Math.floor(n / 60), s: n % 60 });
    return t('uptimeHour', { h: Math.floor(n / 3600), m: Math.floor((n % 3600) / 60) });
  }

  function syncUrl(lang) {
    try {
      var u = new URL(global.location.href);
      u.searchParams.set('lang', lang);
      global.history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (_) {}
  }

  function applyDom(pageType) {
    var doc = global.document;
    doc.documentElement.lang = t('htmlLang');
    doc.title = pageType === 'host' ? t('pageTitleHost') : t('pageTitleAudience');

    var nodes = doc.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = t(nodes[i].getAttribute('data-i18n'));
    }
    var phs = doc.querySelectorAll('[data-i18n-placeholder]');
    for (var j = 0; j < phs.length; j++) {
      phs[j].setAttribute('placeholder', t(phs[j].getAttribute('data-i18n-placeholder')));
    }
    var arias = doc.querySelectorAll('[data-i18n-aria]');
    for (var k = 0; k < arias.length; k++) {
      arias[k].setAttribute('aria-label', t(arias[k].getAttribute('data-i18n-aria')));
    }
    var btns = doc.querySelectorAll('.lang-btn');
    for (var b = 0; b < btns.length; b++) {
      var active = btns[b].getAttribute('data-lang') === currentLang;
      btns[b].classList.toggle('active', active);
      btns[b].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function setLang(next) {
    var norm = normalizeLang(next);
    if (!norm || norm === currentLang) return;
    currentLang = norm;
    try { global.localStorage.setItem(STORAGE_KEY, norm); } catch (_) {}
    syncUrl(norm);
    for (var i = 0; i < listeners.length; i++) {
      listeners[i](currentLang);
    }
  }

  function bindSwitcher(onChange) {
    if (typeof onChange === 'function') listeners.push(onChange);
    var btns = global.document.querySelectorAll('.lang-btn');
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          setLang(btn.getAttribute('data-lang'));
        });
      })(btns[i]);
    }
  }

  global.SR_I18N = {
    getLang: function () { return currentLang; },
    setLang: setLang,
    t: t,
    tagLabel: tagLabel,
    errMessage: errMessage,
    timeAgo: timeAgo,
    formatUptime: formatUptime,
    applyDom: applyDom,
    bindSwitcher: bindSwitcher,
  };
})(window);
