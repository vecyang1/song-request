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
      nowPlayingLabel: '正在演唱',
      nowIdleOpen: '还没开唱，先点一首',
      nowIdlePaused: '暂缓点歌，稍后再试',
      requestedBy: '{name} 点唱',
      openBadge: '点歌开放中',
      closedBadge: '暂停点歌',
      waitAhead: '前面排队 {n} 首',
      waitNone: '当前空闲，点完即唱',
      connected: '实时同步',
      reconnecting: '重连中',
      disconnected: '未连接',
      invalidKeyStatus: '未登录',
      myRequests: '我点的歌',
      statusPlaying: '正在演唱',
      statusWaiting: '排队第 {n} 位',
      repertoire: '今日歌单',
      searchPlaceholder: '搜索歌名或原唱',
      filterAll: '全部',
      actionPick: '点歌',
      actionPicked: '已点',
      actionPlaying: '演唱中',
      noSongsFound: '未找到匹配曲目',
      tipTitle: '喜欢这首歌，请歌手喝一杯',
      tipNote: '长按识别或截图扫码打赏',
      footerAudience: '点歌后按顺序演唱，每人最多同时排 {n} 首',
      sheetTitle: '确认点歌',
      nickLabel: '你的称呼',
      nickPlaceholder: '匿名朋友',
      msgLabel: '想说的话',
      msgPlaceholder: '选填，例如送给身边的朋友',
      cancel: '取消',
      confirmRequest: '提交点歌',
      submitting: '提交中',
      toastPaused: '当前暂停点歌，稍后再试',
      toastQueued: '已入队，当前第 {n} 位',
      toastRequestFailed: '点歌失败，请重试',
      toastNetworkErr: '网络波动，请重试',
      // Login Gate & Session
      gateTitle: '登录主持人控制台',
      gateHint: '输入主持人密钥以管理队列、歌单和现场配置',
      gateUserLabel: '账号',
      gatePassLabel: '主持人密钥',
      gatePlaceholder: '输入主持人密钥',
      gateEnter: '登录控制台',
      gateMissingKey: '请输入主持人密钥',
      gateBadKey: '主持人密钥不正确',
      logoutBtn: '退出',
      toastLoggedOut: '已退出登录',
      // Observability & Actions
      statListeners: '在线连接',
      statSongs: '可点曲目',
      statQueue: '排队待唱',
      statTip: '打赏码',
      tipStatusOn: '已配置',
      tipStatusOff: '未配置',
      healthChecking: '检测中',
      healthOk: '健康',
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
      confirmClearAll: '确定清空全部队列记录？',
      emptyPlaying: '当前无正在演唱曲目',
      emptyWaiting: '待唱队列为空',
      emptyDone: '暂无已结束记录',
      actDone: '唱完了',
      actRequeue: '放回队列',
      actPlay: '开始唱',
      actTop: '置顶',
      actSkip: '跳过',
      actDelete: '删除',
      skippedTag: '已跳过',
      songCountUnit: '{n} 首',
      // Song Manager
      songSearchPlaceholder: '搜歌名、原唱或调式备注',
      visAll: '全部',
      visEnabled: '可点',
      visHidden: '已隐藏',
      btnNewSong: '新增曲目',
      btnBatchImport: '批量导入',
      btnExportJson: '导出备份',
      addSongTitle: '新增曲目',
      editSongTitle: '编辑曲目',
      fieldTitle: '歌名',
      fieldTitlePh: '输入歌名',
      fieldArtist: '原唱',
      fieldArtistPh: '选填',
      fieldTag: '分类',
      fieldTagPh: '民谣',
      fieldKeyNote: '调式与变调夹备注',
      fieldKeyNotePh: '仅主持人可见，如 G调 · Capo 2',
      fieldEnabledLabel: '向观众开放点歌',
      addSongBtn: '加入歌单',
      saveSongBtn: '保存修改',
      currentSongs: '曲目列表',
      emptySongs: '当前筛选下没有曲目',
      actHide: '隐藏',
      actShow: '开放',
      actEdit: '编辑',
      badgeHidden: '已隐藏',
      toastTitleRequired: '歌名不能为空',
      toastSongAdded: '已加入歌单',
      toastSongUpdated: '曲目已更新',
      toastSongHidden: '已对观众隐藏',
      toastSongShown: '已对观众开放',
      toastExported: '已导出歌单备份',
      toastActionFailed: '操作失败',
      // Batch Import
      importTitle: '批量导入曲目',
      importHint: '每行一首，格式：歌名 - 原唱 | 分类 | 调式备注（后两项可省略）',
      importPlaceholder: '老男孩 - 筷子兄弟 | 民谣 | C调 · Capo 0\nApologize - OneRepublic | 英文 | Am · Capo 3',
      importSubmit: '合并导入',
      toastImportEmpty: '请输入至少一行曲目',
      toastImportDone: '导入完成：新增 {added}，更新 {updated}',
      // Stage Settings & Tip
      acceptTitle: '开放观众点歌',
      acceptHintOn: '观众扫码即可提交点歌',
      acceptHintOff: '已暂停接收新的点歌请求',
      stageSettingsTitle: '现场展示与规则',
      fieldStageName: '舞台名称',
      fieldStageNamePh: '留空使用默认名称',
      fieldTipPrompt: '打赏卡片引导语',
      fieldTipPromptPh: '留空使用默认文案',
      fieldMaxPending: '每人最多同时排几首',
      saveSettingsBtn: '保存设置',
      toastSettingsSaved: '现场设置已同步',
      tipMgrTitle: '现场打赏收款码',
      tipMgrDesc: '上传微信或支付宝收款码，观众端实时显示。支持 PNG、JPEG、WebP，不超过 2MB。',
      tipUploadBtn: '上传收款码',
      tipReplaceBtn: '更换收款码',
      tipRemoveBtn: '移除收款码',
      tipEmpty: '尚未上传收款码，观众端不展示打赏区域',
      toastTipUploaded: '打赏码已更新',
      toastTipRemoved: '打赏码已移除',
      toastTipTooLarge: '图片超过 2MB 限制',
      toastTipBadType: '仅支持 PNG、JPEG 或 WebP 图片',
      // QR
      qrAudienceTitle: '观众点歌二维码',
      qrHostTitle: '主持人控制台二维码',
      qrLoading: '生成中',
      qrUnavailable: '二维码服务暂不可用',
      copyUrl: '复制链接',
      downloadQr: '下载图片',
      qrHostWarn: '此链接包含主持人密钥，仅限本人使用，切勿展示给观众。',
      toastCopied: '已复制链接',
      toastCopyFailed: '复制失败，请手动复制',
      toastQrPending: '二维码尚未加载完成',
      // Time
      agoSec: '{n} 秒前',
      agoMin: '{n} 分钟前',
      agoHour: '{n} 小时前',
      uptimeSec: '{n}秒',
      uptimeMin: '{m}分{s}秒',
      uptimeHour: '{h}时{m}分',
      errCodes: {
        paused: '当前暂停点歌，稍后再试',
        missing_client_id: '连接状态异常，请刷新重试',
        song_not_found: '该曲目不在今日歌单中',
        already_requested: '这首歌你已经点过了',
        max_pending: '已达到单人同时排队上限',
        queue_full: '队列已满，请稍后再试',
        invalid_key: '主持人密钥不正确',
        title_required: '歌名不能为空',
        import_empty: '未解析到有效曲目',
        tip_too_large: '图片超过 2MB 限制',
        tip_invalid_format: '仅支持 PNG、JPEG 或 WebP 图片',
      },
    },
    en: {
      htmlLang: 'en',
      pageTitleAudience: 'Live Song Request',
      pageTitleHost: 'Host Console',
      brandAudience: 'Song Request',
      brandHost: 'Host Console',
      nowPlayingLabel: 'Now Playing',
      nowIdleOpen: 'Stage is open — pick the first song',
      nowIdlePaused: 'Requests are paused for a moment',
      requestedBy: 'Requested by {name}',
      openBadge: 'Requests Open',
      closedBadge: 'Requests Paused',
      waitAhead: '{n} in queue',
      waitNone: 'No wait — up next',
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
      tipNote: 'Long-press or save to scan the QR code',
      footerAudience: 'Songs play in queue order. Up to {n} active requests per person.',
      sheetTitle: 'Request Song',
      nickLabel: 'Your name',
      nickPlaceholder: 'Guest',
      msgLabel: 'Note',
      msgPlaceholder: 'Optional dedication or message',
      cancel: 'Cancel',
      confirmRequest: 'Submit Request',
      submitting: 'Sending',
      toastPaused: 'Requests are currently paused',
      toastQueued: 'Added to queue at #{n}',
      toastRequestFailed: 'Could not submit request',
      toastNetworkErr: 'Network error — try again',
      // Login Gate & Session
      gateTitle: 'Sign In to Host Console',
      gateHint: 'Enter your host key to manage the queue, setlist, and stage settings',
      gateUserLabel: 'Account',
      gatePassLabel: 'Host Key',
      gatePlaceholder: 'Enter host key',
      gateEnter: 'Sign In',
      gateMissingKey: 'Enter your host key',
      gateBadKey: 'Invalid host key',
      logoutBtn: 'Sign Out',
      toastLoggedOut: 'Signed out',
      // Observability & Actions
      statListeners: 'Connected',
      statSongs: 'Active Songs',
      statQueue: 'In Queue',
      statTip: 'Tip QR',
      tipStatusOn: 'Active',
      tipStatusOff: 'None',
      healthChecking: 'Checking',
      healthOk: 'Healthy',
      healthErr: 'Degraded',
      healthUptime: 'Up {t}',
      healthProbeBtn: 'Check Health',
      simRequestBtn: 'Test Request',
      toastSimSent: 'Simulated request: {title}',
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
      emptyPlaying: 'Nothing playing right now',
      emptyWaiting: 'Queue is empty',
      emptyDone: 'No finished songs yet',
      actDone: 'Done',
      actRequeue: 'Requeue',
      actPlay: 'Play',
      actTop: 'Pin',
      actSkip: 'Skip',
      actDelete: 'Remove',
      skippedTag: 'Skipped',
      songCountUnit: '{n} songs',
      // Song Manager
      songSearchPlaceholder: 'Search title, artist, or key note',
      visAll: 'All',
      visEnabled: 'Visible',
      visHidden: 'Hidden',
      btnNewSong: 'Add Song',
      btnBatchImport: 'Batch Import',
      btnExportJson: 'Export JSON',
      addSongTitle: 'Add Song',
      editSongTitle: 'Edit Song',
      fieldTitle: 'Title',
      fieldTitlePh: 'Song title',
      fieldArtist: 'Artist',
      fieldArtistPh: 'Optional',
      fieldTag: 'Genre',
      fieldTagPh: 'Folk',
      fieldKeyNote: 'Key & Capo Note',
      fieldKeyNotePh: 'Host-only, e.g. G · Capo 2',
      fieldEnabledLabel: 'Visible to audience',
      addSongBtn: 'Add to Setlist',
      saveSongBtn: 'Save Changes',
      currentSongs: 'Setlist',
      emptySongs: 'No songs match this filter',
      actHide: 'Hide',
      actShow: 'Show',
      actEdit: 'Edit',
      badgeHidden: 'Hidden',
      toastTitleRequired: 'Song title is required',
      toastSongAdded: 'Song added',
      toastSongUpdated: 'Song updated',
      toastSongHidden: 'Hidden from audience',
      toastSongShown: 'Visible to audience',
      toastExported: 'Setlist backup exported',
      toastActionFailed: 'Action failed',
      // Batch Import
      importTitle: 'Batch Import Songs',
      importHint: 'One per line: Title - Artist | Genre | Key Note (genre & note optional)',
      importPlaceholder: 'Apologize - OneRepublic | English | Am · Capo 3\nSomeone You Loved - Lewis Capaldi | English | C · Capo 1',
      importSubmit: 'Merge Import',
      toastImportEmpty: 'Enter at least one song line',
      toastImportDone: 'Imported: {added} added, {updated} updated',
      // Stage Settings & Tip
      acceptTitle: 'Accept Requests',
      acceptHintOn: 'Audience can scan and request songs',
      acceptHintOff: 'New requests are paused',
      stageSettingsTitle: 'Stage Display & Limits',
      fieldStageName: 'Stage Name',
      fieldStageNamePh: 'Leave blank for default',
      fieldTipPrompt: 'Tip Card Prompt',
      fieldTipPromptPh: 'Leave blank for default',
      fieldMaxPending: 'Max Active Requests per Person',
      saveSettingsBtn: 'Save Settings',
      toastSettingsSaved: 'Settings saved',
      tipMgrTitle: 'Tip QR Code',
      tipMgrDesc: 'Upload a payment QR code to display live on the audience page. PNG, JPEG, or WebP up to 2MB.',
      tipUploadBtn: 'Upload QR',
      tipReplaceBtn: 'Replace QR',
      tipRemoveBtn: 'Remove QR',
      tipEmpty: 'No tip QR uploaded. Tip card stays hidden on the audience page.',
      toastTipUploaded: 'Tip QR updated',
      toastTipRemoved: 'Tip QR removed',
      toastTipTooLarge: 'Image exceeds 2MB limit',
      toastTipBadType: 'Only PNG, JPEG, or WebP images are supported',
      // QR
      qrAudienceTitle: 'Audience QR Code',
      qrHostTitle: 'Host Console QR Code',
      qrLoading: 'Generating',
      qrUnavailable: 'QR generator unavailable',
      copyUrl: 'Copy Link',
      downloadQr: 'Download PNG',
      qrHostWarn: 'Contains your private host key. Keep this private and never share with audience.',
      toastCopied: 'Link copied',
      toastCopyFailed: 'Copy failed',
      toastQrPending: 'QR code is still loading',
      // Time
      agoSec: '{n}s ago',
      agoMin: '{n}m ago',
      agoHour: '{n}h ago',
      uptimeSec: '{n}s',
      uptimeMin: '{m}m {s}s',
      uptimeHour: '{h}h {m}m',
      errCodes: {
        paused: 'Requests are currently paused',
        missing_client_id: 'Session expired — refresh and try again',
        song_not_found: 'Song is not in today’s setlist',
        already_requested: 'You already requested this song',
        max_pending: 'Active request limit reached',
        queue_full: 'Queue is full — try again shortly',
        invalid_key: 'Invalid host key',
        title_required: 'Song title is required',
        import_empty: 'No valid songs found',
        tip_too_large: 'Image exceeds 2MB limit',
        tip_invalid_format: 'Only PNG, JPEG, or WebP images are supported',
      },
    },
    ja: {
      htmlLang: 'ja',
      pageTitleAudience: 'ライブ曲リクエスト',
      pageTitleHost: 'ホスト管理画面',
      brandAudience: '曲リクエスト',
      brandHost: 'ホスト管理',
      nowPlayingLabel: '演奏中',
      nowIdleOpen: '最初の1曲をリクエストしてください',
      nowIdlePaused: 'リクエストを一時停止中です',
      requestedBy: '{name} のリクエスト',
      openBadge: '受付中',
      closedBadge: '一時停止',
      waitAhead: '待ち {n} 曲',
      waitNone: '待ちなし・すぐ演奏',
      connected: '接続中',
      reconnecting: '再接続中',
      disconnected: '切断',
      invalidKeyStatus: '未ログイン',
      myRequests: '自分のリクエスト',
      statusPlaying: '演奏中',
      statusWaiting: '{n} 番目',
      repertoire: '本日の曲目',
      searchPlaceholder: '曲名・アーティストを検索',
      filterAll: 'すべて',
      actionPick: '予約',
      actionPicked: '予約済',
      actionPlaying: '演奏中',
      noSongsFound: '該当する曲がありません',
      tipTitle: '演奏が気に入ったらチップで応援',
      tipNote: '長押しまたは保存してスキャン',
      footerAudience: '順番に演奏します。1人あたり同時に{n}曲まで予約できます。',
      sheetTitle: '曲をリクエスト',
      nickLabel: 'お名前',
      nickPlaceholder: 'ゲスト',
      msgLabel: 'メッセージ',
      msgPlaceholder: '任意・ひとこと添える場合',
      cancel: 'キャンセル',
      confirmRequest: 'リクエスト送信',
      submitting: '送信中',
      toastPaused: '現在リクエストを停止中です',
      toastQueued: '予約しました（{n}番目）',
      toastRequestFailed: '送信に失敗しました',
      toastNetworkErr: '通信エラーが発生しました',
      // Login Gate & Session
      gateTitle: 'ホスト管理にログイン',
      gateHint: 'キュー・曲目・ステージ設定を管理するにはホストキーが必要です',
      gateUserLabel: 'アカウント',
      gatePassLabel: 'ホストキー',
      gatePlaceholder: 'ホストキーを入力',
      gateEnter: 'ログイン',
      gateMissingKey: 'ホストキーを入力してください',
      gateBadKey: 'ホストキーが正しくありません',
      logoutBtn: 'ログアウト',
      toastLoggedOut: 'ログアウトしました',
      // Observability & Actions
      statListeners: '接続数',
      statSongs: '公開曲目',
      statQueue: '待ち曲',
      statTip: '投げ銭QR',
      tipStatusOn: '設定済',
      tipStatusOff: '未設定',
      healthChecking: '確認中',
      healthOk: '正常',
      healthErr: '異常',
      healthUptime: '稼働 {t}',
      healthProbeBtn: 'ヘルス確認',
      simRequestBtn: '模擬予約',
      toastSimSent: 'テスト予約を送信：{title}',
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
      confirmClearAll: 'すべてのキュー履歴を削除しますか？',
      emptyPlaying: '現在演奏中の曲はありません',
      emptyWaiting: '待機中の曲はありません',
      emptyDone: '履歴はまだありません',
      actDone: '完了',
      actRequeue: '戻す',
      actPlay: '演奏開始',
      actTop: '先頭へ',
      actSkip: 'スキップ',
      actDelete: '削除',
      skippedTag: 'スキップ済',
      songCountUnit: '{n} 曲',
      // Song Manager
      songSearchPlaceholder: '曲名・アーティスト・キーメモを検索',
      visAll: 'すべて',
      visEnabled: '公開中',
      visHidden: '非公開',
      btnNewSong: '曲を追加',
      btnBatchImport: '一括取込',
      btnExportJson: 'JSON書出',
      addSongTitle: '曲を追加',
      editSongTitle: '曲を編集',
      fieldTitle: '曲名',
      fieldTitlePh: '曲名を入力',
      fieldArtist: 'アーティスト',
      fieldArtistPh: '任意',
      fieldTag: 'ジャンル',
      fieldTagPh: 'フォーク',
      fieldKeyNote: 'キー・カポメモ',
      fieldKeyNotePh: 'ホスト専用・例 G調 · Capo 2',
      fieldEnabledLabel: '観客に公開する',
      addSongBtn: 'リストに追加',
      saveSongBtn: '変更を保存',
      currentSongs: '登録済みの曲目',
      emptySongs: '条件に一致する曲がありません',
      actHide: '非公開',
      actShow: '公開',
      actEdit: '編集',
      badgeHidden: '非公開',
      toastTitleRequired: '曲名を入力してください',
      toastSongAdded: '曲を追加しました',
      toastSongUpdated: '曲目を更新しました',
      toastSongHidden: '観客から非表示にしました',
      toastSongShown: '観客に公開しました',
      toastExported: '曲目バックアップを書き出しました',
      toastActionFailed: '操作に失敗しました',
      // Batch Import
      importTitle: '曲目を一括インポート',
      importHint: '1行に1曲：曲名 - アーティスト | ジャンル | キーメモ（後ろ2つは任意）',
      importPlaceholder: 'Apologize - OneRepublic | 洋楽 | Am · Capo 3\nSomeone You Loved - Lewis Capaldi | 洋楽 | C · Capo 1',
      importSubmit: '統合インポート',
      toastImportEmpty: '1行以上入力してください',
      toastImportDone: '取込完了：追加 {added}、更新 {updated}',
      // Stage Settings & Tip
      acceptTitle: 'リクエスト受付',
      acceptHintOn: '観客がQRから曲を予約できます',
      acceptHintOff: '新規リクエストを停止中です',
      stageSettingsTitle: 'ステージ表示と制限',
      fieldStageName: 'ステージ名',
      fieldStageNamePh: '空欄の場合は標準名を使用',
      fieldTipPrompt: '投げ銭カードの案内文',
      fieldTipPromptPh: '空欄の場合は標準文を使用',
      fieldMaxPending: '1人あたりの同時予約上限',
      saveSettingsBtn: '設定を保存',
      toastSettingsSaved: '設定を反映しました',
      tipMgrTitle: '投げ銭QRコード',
      tipMgrDesc: '決済用QRをアップロードすると観客ページに即時反映されます。PNG・JPEG・WebP（2MB以下）。',
      tipUploadBtn: 'QRをアップロード',
      tipReplaceBtn: 'QRを変更',
      tipRemoveBtn: 'QRを削除',
      tipEmpty: '投げ銭QRは未設定です。観客ページでは非表示になります。',
      toastTipUploaded: '投げ銭QRを更新しました',
      toastTipRemoved: '投げ銭QRを削除しました',
      toastTipTooLarge: '画像サイズが2MBを超えています',
      toastTipBadType: 'PNG・JPEG・WebP形式のみ対応しています',
      // QR
      qrAudienceTitle: '観客用リクエストQR',
      qrHostTitle: 'ホスト管理用QR',
      qrLoading: '生成中',
      qrUnavailable: 'QR生成を利用できません',
      copyUrl: 'リンクコピー',
      downloadQr: '画像を保存',
      qrHostWarn: 'このリンクにはホストキーが含まれます。観客には絶対に見せないでください。',
      toastCopied: 'リンクをコピーしました',
      toastCopyFailed: 'コピーに失敗しました',
      toastQrPending: 'QRを読み込み中です',
      // Time
      agoSec: '{n}秒前',
      agoMin: '{n}分前',
      agoHour: '{n}時間前',
      uptimeSec: '{n}秒',
      uptimeMin: '{m}分{s}秒',
      uptimeHour: '{h}時間{m}分',
      errCodes: {
        paused: '現在リクエストを停止中です',
        missing_client_id: '接続を再読み込みしてください',
        song_not_found: '本日の曲目に含まれていません',
        already_requested: 'この曲はすでに予約済みです',
        max_pending: '同時予約の上限に達しました',
        queue_full: 'キューが満員です。少しお待ちください',
        invalid_key: 'ホストキーが正しくありません',
        title_required: '曲名を入力してください',
        import_empty: '有効な曲目が見つかりません',
        tip_too_large: '画像サイズが2MBを超えています',
        tip_invalid_format: 'PNG・JPEG・WebP形式のみ対応しています',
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
