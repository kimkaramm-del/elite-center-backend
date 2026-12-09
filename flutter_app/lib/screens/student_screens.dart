import 'package:material_ui/material_ui.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';

import '../data/api_client.dart';
import '../data/community_feed_source.dart';
import '../data/firebase_messaging_service.dart';
import '../data/notification_permission.dart';
import '../theme.dart';
import '../widgets/education_widgets.dart' as education;
import '../widgets/responsive_layout.dart';
import 'auth_screens.dart';

class FeedScreen extends StatefulWidget {
  const FeedScreen({
    required this.student,
    required this.onLogin,
    this.source,
    super.key,
  });

  final JsonMap? student;
  final VoidCallback onLogin;
  final CommunityFeedSource? source;

  @override
  State<FeedScreen> createState() => _FeedScreenState();
}

class _FeedScreenState extends State<FeedScreen> {
  final _composer = TextEditingController();
  List<JsonMap> _posts = [];
  int? _nextCursor;
  bool _isLoading = true;
  bool _isBusy = false;
  String? _error;
  final Set<String> _minePostIds = {};
  int _identityGeneration = 0;
  static const _defaultSource = EliteApiCommunityFeedSource();

  @override
  void initState() {
    super.initState();
    if (widget.student != null) _load();
  }

  @override
  void didUpdateWidget(covariant FeedScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_feedIdentity(oldWidget.student) == _feedIdentity(widget.student)) return;

    _identityGeneration += 1;
    _posts = [];
    _nextCursor = null;
    _minePostIds.clear();
    _error = null;
    _isBusy = false;
    _isLoading = widget.student != null;
    if (widget.student != null) _load();
  }

  String? _feedIdentity(JsonMap? student) {
    if (student == null) return null;
    final role = student['role'] is String ? student['role'] as String : 'student';
    final subscriptionId = student['subscriptionId'];
    if (subscriptionId is String && subscriptionId.trim().isNotEmpty) {
      return '$role:subscription:${subscriptionId.trim()}';
    }
    final email = student['email'];
    if (email is String && email.trim().isNotEmpty) {
      return '$role:email:${email.trim().toLowerCase()}';
    }
    final id = student['id'];
    if (id is String && id.trim().isNotEmpty) return '$role:id:${id.trim()}';
    return null;
  }

  @override
  void dispose() {
    _composer.dispose();
    super.dispose();
  }

  Future<void> _load({bool append = false}) async {
    final generation = _identityGeneration;
    final source = widget.source ?? _defaultSource;
    setState(() {
      _isLoading = true;
      _error = null;
    });
    try {
      final result = await source.posts(
        cursor: append ? (_nextCursor ?? 0) : 0,
      );
      if (!mounted || generation != _identityGeneration) return;
      setState(() {
        final items = asJsonList(result['items']);
        _posts = append ? [..._posts, ...items] : items;
        _nextCursor = result['nextCursor'] as int?;
      });
      if (!append) {
        final mine = await source.mine();
        if (!mounted || generation != _identityGeneration) return;
        setState(() {
          _minePostIds
            ..clear()
            ..addAll(
              asJsonList(
                mine['items'],
              ).map((post) => post['id'] as String?).whereType<String>(),
            );
        });
      }
    } on ApiException catch (error) {
      if (mounted && generation == _identityGeneration) {
        setState(() => _error = error.message);
      }
    } finally {
      if (mounted && generation == _identityGeneration) {
        setState(() => _isLoading = false);
      }
    }
  }

  Future<void> _publish() async {
    final text = _composer.text.trim();
    if (text.isEmpty || _isBusy) return;
    setState(() {
      _isBusy = true;
      _error = null;
    });
    try {
      final result = await EliteApi.instance.createPost(text);
      if (!mounted) return;
      setState(() {
        _posts = [asJsonMap(result['item']), ..._posts];
        _composer.clear();
      });
      FocusScope.of(context).unfocus();
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _togglePost(String id, {required bool reaction}) async {
    final index = _posts.indexWhere((post) => post['id'] == id);
    if (index < 0) return;
    final generation = _identityGeneration;
    final source = widget.source ?? _defaultSource;
    final previous = _posts[index];
    final isLiked = previous['isLiked'] as bool? ?? false;
    final isSaved = previous['isSaved'] as bool? ?? false;
    final reactionCount = previous['reactionCount'] as int? ?? 0;
    setState(() {
      _posts[index] = reaction
          ? {
              ...previous,
              'isLiked': !isLiked,
              'reactionCount': (reactionCount + (isLiked ? -1 : 1)).clamp(
                0,
                999999,
              ),
            }
          : {...previous, 'isSaved': !isSaved};
    });
    try {
      final result = reaction
          ? await source.react(id)
          : await source.bookmark(id);
      if (!mounted || generation != _identityGeneration) return;
      final currentIndex = _posts.indexWhere((post) => post['id'] == id);
      if (currentIndex < 0) return;
      setState(() {
        _posts[currentIndex] = {..._posts[currentIndex], ...result};
      });
    } on ApiException catch (error) {
      if (mounted && generation == _identityGeneration) {
        final currentIndex = _posts.indexWhere((post) => post['id'] == id);
        if (currentIndex < 0) return;
        setState(() {
          _posts[currentIndex] = previous;
          _error = error.message;
        });
      }
    }
  }

  Future<void> _openComposer() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: EliteColors.paper,
      builder: (sheetContext) => Padding(
        padding: EdgeInsets.only(
          left: 18,
          right: 18,
          top: 18,
          bottom: MediaQuery.viewInsetsOf(sheetContext).bottom + 18,
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'مشاركة جديدة',
                style: Theme.of(sheetContext).textTheme.titleLarge,
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _composer,
                autofocus: true,
                maxLength: 2000,
                maxLines: 5,
                decoration: const InputDecoration(
                  hintText: 'ما الفائدة التي تود مشاركتها اليوم؟',
                  counterText: '',
                ),
              ),
              const SizedBox(height: 10),
              FilledButton.icon(
                onPressed: _isBusy
                    ? null
                    : () async {
                        await _publish();
                        if (sheetContext.mounted &&
                            _composer.text.trim().isEmpty) {
                          Navigator.of(sheetContext).pop();
                        }
                      },
                icon: const Icon(Icons.send_rounded),
                label: Text(_isBusy ? 'جارٍ النشر...' : 'نشر في الموجز'),
              ),
              if (_error != null) ...[
                const SizedBox(height: 10),
                education.ErrorBanner(
                  message: _error!,
                  onDismiss: () => setState(() => _error = null),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _deletePost(String id) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('حذف المنشور؟'),
        content: const Text('سيتم إزالة المنشور من الموجز للطلاب.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('حذف'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await EliteApi.instance.deletePost(id);
      if (!mounted) return;
      setState(() {
        _posts.removeWhere((post) => post['id'] == id);
        _minePostIds.remove(id);
      });
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    }
  }

  Future<void> _reportPost(String id) async {
    final reason = await showDialog<String>(
      context: context,
      builder: (dialogContext) {
        final controller = TextEditingController();
        return AlertDialog(
          title: const Text('الإبلاغ عن المنشور'),
          content: TextField(
            controller: controller,
            maxLength: 300,
            maxLines: 3,
            decoration: const InputDecoration(hintText: 'اكتب سبب الإبلاغ'),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () =>
                  Navigator.of(dialogContext).pop(controller.text.trim()),
              child: const Text('إرسال'),
            ),
          ],
        );
      },
    );
    if (reason == null || reason.isEmpty) return;
    try {
      await EliteApi.instance.reportPost(id, reason);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم إرسال الإبلاغ للمراجعة')),
      );
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    }
  }

  Future<void> _openComments(JsonMap post) async {
    final added = await showModalBottomSheet<JsonMap>(
      context: context,
      isScrollControlled: true,
      backgroundColor: EliteColors.paper,
      builder: (_) => _CommentsSheet(post: post),
    );
    if (added == null || !mounted) return;
    setState(() {
      _posts = _posts.map((item) {
        if (item['id'] != post['id']) return item;
        return {
          ...item,
          'comments': [...asJsonList(item['comments']), added],
          'commentCount': (item['commentCount'] as int? ?? 0) + 1,
        };
      }).toList();
    });
  }

  @override
  Widget build(BuildContext context) {
    if (widget.student == null) {
      return _SignInPrompt(onLogin: widget.onLogin);
    }
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _openComposer,
        icon: const Icon(Icons.edit_rounded),
        label: const Text('مشاركة'),
      ),
      body: RefreshIndicator(
        color: EliteColors.wine,
        onRefresh: () => _load(),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 26),
          children: [
            HoverDepth(
              depth: 8,
              borderRadius: BorderRadius.circular(21),
              child: TechnicalBackdrop(
                borderRadius: BorderRadius.circular(21),
                child: Padding(
                  padding: const EdgeInsets.all(17),
                  child: Row(
                    children: [
                      Container(
                        width: 43,
                        height: 43,
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: .1),
                          borderRadius: BorderRadius.circular(15),
                          border: Border.all(
                            color: EliteColors.gold.withValues(alpha: .55),
                          ),
                        ),
                        child: const Icon(
                          Icons.forum_outlined,
                          color: EliteColors.goldPale,
                        ),
                      ),
                      const SizedBox(width: 11),
                      const Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            SectionLabel('موجز المجتمع'),
                            SizedBox(height: 4),
                            Text(
                              'موجز الطلاب',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 19,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const DataPill(
                        icon: Icons.lock_outline,
                        label: 'آمن',
                        color: EliteColors.goldPale,
                      ),
                    ],
                  ),
                ),
              ),
            ),
            const SizedBox(height: 9),
            Text(
              'مساحة آمنة لتبادل الفائدة والمعرفة باحترام.',
              style: TextStyle(color: EliteColors.muted, fontSize: 12),
            ),
            const SizedBox(height: 17),
            if (_error != null) ...[
              const SizedBox(height: 12),
              education.ErrorBanner(
                message: _error!,
                onRetry: () => _load(),
                onDismiss: () => setState(() => _error = null),
              ),
            ],
            const SizedBox(height: 22),
            Row(
              children: [
                Expanded(
                  child: Text(
                    'آخر المشاركات',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
                Text(
                  '${_posts.length} مشاركة',
                  style: Theme.of(context).textTheme.labelSmall,
                ),
              ],
            ),
            const SizedBox(height: 11),
            if (_isLoading && _posts.isEmpty)
              const education.ShimmerLoadingList(itemCount: 3)
            else if (_posts.isEmpty && _error == null)
              const _EmptyStudentState(
                icon: Icons.forum_outlined,
                title: 'لا توجد مشاركات بعد',
                message: 'كن أول من يشارك فائدة مع زملائه.',
              )
            else ...[
              ..._posts.map(
                (post) => _PostCard(
                  post: post,
                  isMine: _minePostIds.contains(post['id'] as String),
                  onReaction: () =>
                      _togglePost(post['id'] as String, reaction: true),
                  onBookmark: () =>
                      _togglePost(post['id'] as String, reaction: false),
                  onComments: () => _openComments(post),
                  onDelete: () => _deletePost(post['id'] as String),
                  onReport: () => _reportPost(post['id'] as String),
                ),
              ),
              if (_nextCursor != null)
                OutlinedButton.icon(
                  onPressed: _isLoading ? null : () => _load(append: true),
                  icon: const Icon(Icons.expand_more_rounded),
                  label: Text(_isLoading ? 'جارٍ التحميل...' : 'مشاركات أقدم'),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

class _PostCard extends StatelessWidget {
  const _PostCard({
    required this.post,
    required this.isMine,
    required this.onReaction,
    required this.onBookmark,
    required this.onComments,
    required this.onDelete,
    required this.onReport,
  });

  final JsonMap post;
  final bool isMine;
  final VoidCallback onReaction;
  final VoidCallback onBookmark;
  final VoidCallback onComments;
  final VoidCallback onDelete;
  final VoidCallback onReport;

  @override
  Widget build(BuildContext context) {
    final author = asJsonMap(post['author']);
    return HoverDepth(
      borderRadius: BorderRadius.circular(20),
      depth: 5,
      child: Card(
        margin: const EdgeInsets.only(bottom: 11),
        child: Padding(
          padding: const EdgeInsets.all(15),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  CircleAvatar(
                    radius: 19,
                    backgroundColor: EliteColors.gold.withValues(alpha: .2),
                    foregroundColor: EliteColors.wine,
                    child: Text(
                      (author['studentName'] as String? ?? 'ط')
                          .characters
                          .first,
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Flexible(
                              child: Text(
                                author['studentName'] as String? ?? 'طالب',
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  color: EliteColors.ink,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                            if (author['isTeacher'] == true) ...[
                              const SizedBox(width: 5),
                              const _RoleBadge(isTeacher: true),
                            ] else if (author['isVerified'] == true) ...[
                              const SizedBox(width: 5),
                              const _RoleBadge(isTeacher: false),
                            ],
                          ],
                        ),
                        Text(
                          '${author['grade'] ?? ''}  •  ${_formatDate(post['createdAt'])}',
                          style: Theme.of(
                            context,
                          ).textTheme.bodyMedium?.copyWith(fontSize: 10),
                        ),
                      ],
                    ),
                  ),
                  PopupMenuButton<String>(
                    tooltip: 'خيارات المنشور',
                    onSelected: (value) {
                      if (value == 'delete') {
                        onDelete();
                      } else if (value == 'report') {
                        onReport();
                      }
                    },
                    itemBuilder: (_) => [
                      if (isMine)
                        const PopupMenuItem(
                          value: 'delete',
                          child: Text('حذف المنشور'),
                        )
                      else
                        const PopupMenuItem(
                          value: 'report',
                          child: Text('الإبلاغ عن المنشور'),
                        ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 13),
              Text(
                post['text'] as String? ?? '',
                style: Theme.of(context).textTheme.bodyLarge,
              ),
              const SizedBox(height: 12),
              Divider(height: 1, color: EliteColors.line),
              Row(
                children: [
                  _PostAction(
                    icon: (post['isLiked'] as bool? ?? false)
                        ? Icons.favorite_rounded
                        : Icons.favorite_border_rounded,
                    label: '${post['reactionCount'] ?? 0}',
                    isActive: post['isLiked'] as bool? ?? false,
                    onTap: onReaction,
                  ),
                  _PostAction(
                    icon: Icons.mode_comment_outlined,
                    label: '${post['commentCount'] ?? 0}',
                    onTap: onComments,
                  ),
                  const Spacer(),
                  IconButton(
                    tooltip: post['isSaved'] == true
                        ? 'إزالة من المحفوظات'
                        : 'حفظ المنشور',
                    onPressed: onBookmark,
                    icon: Icon(
                      post['isSaved'] == true
                          ? Icons.bookmark_rounded
                          : Icons.bookmark_border_rounded,
                      color: post['isSaved'] == true
                          ? EliteColors.wine
                          : EliteColors.muted,
                      size: 20,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PostAction extends StatelessWidget {
  const _PostAction({
    required this.icon,
    required this.label,
    required this.onTap,
    this.isActive = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool isActive;

  @override
  Widget build(BuildContext context) => TextButton.icon(
    onPressed: onTap,
    style: TextButton.styleFrom(
      foregroundColor: isActive ? EliteColors.wine : EliteColors.muted,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      textStyle: const TextStyle(fontSize: 11),
    ),
    icon: Icon(icon, size: 17),
    label: Text(label),
  );
}

class _CommentsSheet extends StatefulWidget {
  const _CommentsSheet({required this.post});

  final JsonMap post;

  @override
  State<_CommentsSheet> createState() => _CommentsSheetState();
}

class _CommentsSheetState extends State<_CommentsSheet> {
  final _text = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    if (_text.text.trim().isEmpty || _sending) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final result = await EliteApi.instance.addComment(
        widget.post['id'] as String,
        _text.text,
      );
      if (mounted) Navigator.of(context).pop(asJsonMap(result['item']));
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final comments = asJsonList(widget.post['comments']);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          18,
          20,
          MediaQuery.viewInsetsOf(context).bottom + 18,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    'التعليقات',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
                Text('${widget.post['commentCount'] ?? comments.length}'),
              ],
            ),
            const SizedBox(height: 12),
            if (comments.isEmpty)
              const Padding(
                padding: EdgeInsets.all(18),
                child: Text('كن أول من يعلّق على هذه المشاركة.'),
              )
            else
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: comments.length,
                  separatorBuilder: (_, _) =>
                      const Divider(height: 12, color: EliteColors.line),
                  itemBuilder: (context, index) {
                    final comment = comments[index];
                    final author = asJsonMap(comment['author']);
                    return Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Flexible(
                            child: Text.rich(
                              TextSpan(
                                children: [
                                  TextSpan(
                                    text:
                                        '${author['studentName'] ?? 'طالب'}: ',
                                    style: const TextStyle(
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  TextSpan(
                                    text: comment['text'] as String? ?? '',
                                  ),
                                ],
                              ),
                            ),
                          ),
                          if (author['isTeacher'] == true) ...[
                            const SizedBox(width: 5),
                            const _RoleBadge(isTeacher: true),
                          ] else if (author['isVerified'] == true) ...[
                            const SizedBox(width: 5),
                            const _RoleBadge(isTeacher: false),
                          ],
                        ],
                      ),
                    );
                  },
                ),
              ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _text,
                    maxLength: 1000,
                    maxLines: 1,
                    decoration: const InputDecoration(
                      hintText: 'أضف تعليقاً...',
                      counterText: '',
                      contentPadding: EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 12,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                IconButton.filled(
                  onPressed: _sending ? null : _send,
                  icon: const Icon(Icons.send_rounded),
                ),
              ],
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              education.ErrorBanner(
                message: _error!,
                onRetry: _send,
                onDismiss: () => setState(() => _error = null),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _RoleBadge extends StatelessWidget {
  const _RoleBadge({required this.isTeacher});

  final bool isTeacher;

  @override
  Widget build(BuildContext context) => Tooltip(
    message: isTeacher ? 'أستاذ معتمد' : 'طالب موثق',
    child: Icon(
      isTeacher ? Icons.school_rounded : Icons.verified_rounded,
      size: 16,
      color: EliteColors.wine,
    ),
  );
}

class NotificationSettingsScreen extends StatefulWidget {
  const NotificationSettingsScreen({required this.isLoggedIn, super.key});

  final bool isLoggedIn;

  @override
  State<NotificationSettingsScreen> createState() =>
      _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState extends State<NotificationSettingsScreen>
    with WidgetsBindingObserver {
  AuthorizationStatus? _status;
  bool _isLoading = true;
  bool _isBusy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadStatus();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _loadStatus();
  }

  Future<void> _loadStatus() async {
    if (mounted) {
      setState(() {
        _isLoading = true;
        _error = null;
      });
    }
    if (!FirebaseMessagingService.isInitialized) {
      if (mounted) {
        setState(() {
          _status = null;
          _isLoading = false;
        });
      }
      return;
    }
    try {
      final settings = await FirebaseMessaging.instance
          .getNotificationSettings();
      if (mounted) {
        setState(() {
          _status = settings.authorizationStatus;
          _isLoading = false;
        });
      }
    } on FirebaseException catch (error) {
      if (mounted) {
        setState(() {
          _error = 'تعذر قراءة حالة الإشعارات: ${error.message ?? error.code}';
          _isLoading = false;
        });
      }
    } on PlatformException catch (error) {
      if (mounted) {
        setState(() {
          _error = 'تعذر قراءة حالة الإشعارات: ${error.message ?? error.code}';
          _isLoading = false;
        });
      }
    }
  }

  Future<void> _enableNotifications() async {
    setState(() {
      _isBusy = true;
      _error = null;
    });
    try {
      if (!FirebaseMessagingService.isInitialized) {
        _error = 'خدمة Firebase للإشعارات غير مهيأة على هذا الجهاز.';
        return;
      }
      _status = await FirebaseMessagingService.requestPermission();
      if (widget.isLoggedIn &&
          (_status == AuthorizationStatus.authorized ||
              _status == AuthorizationStatus.provisional)) {
        final installationId =
            await FirebaseMessagingService.currentInstallationIdIfAuthorized();
        if (installationId != null) {
          await EliteApi.instance.registerNotificationDevice(installationId);
        }
      }
    } on ApiException catch (error) {
      _error = error.message;
    } on FirebaseException catch (error) {
      _error = 'تعذر تفعيل الإشعارات: ${error.message ?? error.code}';
    } on PlatformException catch (error) {
      _error = 'تعذر تفعيل الإشعارات: ${error.message ?? error.code}';
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _openSystemSettings() async {
    try {
      await NotificationPermission.openAppNotificationSettings();
    } on PlatformException catch (error) {
      if (mounted) {
        setState(
          () => _error =
              'تعذر فتح إعدادات الجهاز: ${error.message ?? error.code}',
        );
      }
    }
  }

  bool get _enabled =>
      _status == AuthorizationStatus.authorized ||
      _status == AuthorizationStatus.provisional;

  String get _statusLabel {
    if (_isLoading) return 'جارٍ التحقق من حالة الإشعارات...';
    if (_status == AuthorizationStatus.authorized) return 'مفعّلة';
    if (_status == AuthorizationStatus.provisional) return 'مفعّلة بهدوء';
    if (_status == AuthorizationStatus.denied) {
      return 'موقوفة من إعدادات الجهاز';
    }
    if (_status == AuthorizationStatus.notDetermined) {
      return 'لم يتم اختيار حالة';
    }
    return 'خدمة الإشعارات غير مهيأة';
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('الإعدادات')),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 28),
      children: [
        const PageHeading(
          kicker: 'تفضيلات التطبيق',
          title: 'إعدادات الإشعارات',
          subtitle:
              'تحكم بتنبيهات العلامات وإعلانات الإدارة وحالة طلب التسجيل.',
        ),
        const SizedBox(height: 18),
        Card(
          child: SwitchListTile(
            value: _enabled,
            onChanged: _isBusy
                ? null
                : (enabled) =>
                      enabled ? _enableNotifications() : _openSystemSettings(),
            secondary: const Icon(Icons.notifications_active_outlined),
            title: const Text('الإشعارات'),
            subtitle: Text(_statusLabel),
          ),
        ),
        const SizedBox(height: 10),
        OutlinedButton.icon(
          onPressed: _isBusy ? null : _openSystemSettings,
          icon: const Icon(Icons.settings_outlined),
          label: const Text('فتح إعدادات إشعارات الجهاز'),
        ),
        if (!_enabled && widget.isLoggedIn) ...[
          const SizedBox(height: 10),
          FilledButton.icon(
            onPressed: _isBusy ? null : _enableNotifications,
            icon: const Icon(Icons.notifications_active_outlined),
            label: Text(_isBusy ? 'جارٍ التفعيل...' : 'تفعيل الإشعارات'),
          ),
        ],
        if (_error != null) ...[
          const SizedBox(height: 14),
          education.ErrorBanner(
            message: _error!,
            onRetry: _loadStatus,
            onDismiss: () => setState(() => _error = null),
          ),
        ],
      ],
    ),
  );
}

class AccountScreen extends StatefulWidget {
  const AccountScreen({
    required this.student,
    required this.unreadByType,
    required this.onLogin,
    required this.onLogout,
    this.onUnreadChanged,
    super.key,
  });

  final JsonMap? student;
  final Map<String, int> unreadByType;
  final VoidCallback onLogin;
  final Future<void> Function() onLogout;
  final Future<void> Function()? onUnreadChanged;

  @override
  State<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends State<AccountScreen> {
  late Future<JsonMap>? _profile;
  bool _isLoggingOut = false;
  String? _logoutError;

  @override
  void initState() {
    super.initState();
    _profile = widget.student == null ? null : EliteApi.instance.profile();
  }

  @override
  void didUpdateWidget(covariant AccountScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.student == null && widget.student != null) {
      _profile = EliteApi.instance.profile();
    } else if (oldWidget.student != null && widget.student == null) {
      _profile = null;
    }
  }

  Future<void> _logout() async {
    setState(() {
      _isLoggingOut = true;
      _logoutError = null;
    });
    try {
      await widget.onLogout();
    } on ApiException catch (error) {
      if (mounted) setState(() => _logoutError = error.message);
    } finally {
      if (mounted) setState(() => _isLoggingOut = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final student = widget.student;
    if (student == null) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 26),
        children: [
          PageHeading(
            kicker: 'مساحة الطالب',
            title: 'مساحة الطالب',
            subtitle: 'سجّل الدخول لمتابعة بياناتك الدراسية بأمان.',
          ),
          const SizedBox(height: 22),
          HoverDepth(
            depth: 9,
            child: TechnicalBackdrop(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Icon(
                      Icons.shield_moon_outlined,
                      color: EliteColors.gold,
                      size: 32,
                    ),
                    const SizedBox(height: 13),
                    const Text(
                      'مساحة خاصة بك',
                      style: TextStyle(
                        color: Colors.white,
                        fontSize: 21,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 5),
                    const Text(
                      'نتائجك، طلباتك، وإعلانات الإدارة في مكان واحد.',
                      style: TextStyle(color: Colors.white70, height: 1.6),
                    ),
                    const SizedBox(height: 17),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        onPressed: widget.onLogin,
                        style: FilledButton.styleFrom(
                          backgroundColor: EliteColors.gold,
                          foregroundColor: EliteColors.ink,
                        ),
                        child: const Text('تسجيل الدخول'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<JsonMap>(
                builder: (_) => const RegistrationScreen(),
              ),
            ),
            icon: const Icon(Icons.person_add_alt_1_rounded),
            label: const Text('طلب تسجيل جديد'),
          ),
          const SizedBox(height: 10),
          _AccountLink(
            icon: Icons.settings_outlined,
            title: 'الإعدادات',
            subtitle: 'إدارة إشعارات التطبيق',
            onTap: () => _openSettings(context, isLoggedIn: false),
          ),
        ],
      );
    }

    return FutureBuilder<JsonMap>(
      future: _profile,
      builder: (context, snapshot) {
        final profile = snapshot.data ?? student;
        final textScale = MediaQuery.textScalerOf(
          context,
        ).scale(1).clamp(1.0, 1.6);
        final gridWidth = MediaQuery.sizeOf(context).width - 40;
        final isTeacher =
            profile['role'] == 'teacher' || profile['isTeacher'] == true;
        final subjects = (profile['subjects'] as List? ?? const [])
            .whereType<String>()
            .toList();
        return ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
          children: [
            PageHeading(
              kicker: 'الملف الدراسي',
              title: isTeacher ? 'حساب الأستاذ' : 'ملفي الدراسي',
              subtitle: isTeacher
                  ? 'حساب معتمد من إدارة مركز النخبة.'
                  : 'بيانات اشتراكك ومساحتك التعليمية.',
            ),
            const SizedBox(height: 17),
            if (snapshot.hasError)
              education.ErrorBanner(
                message: snapshot.error is ApiException
                    ? (snapshot.error! as ApiException).message
                    : 'تعذر تحميل بيانات الملف الشخصي.',
                onRetry: () {
                  setState(() => _profile = EliteApi.instance.profile());
                },
              )
            else if (!snapshot.hasData)
              const education.ShimmerLoadingList(itemCount: 1)
            else
              _StudentIdCard(profile: profile),
            if (!isTeacher) ...[
              const SizedBox(height: 12),
              const SizedBox(height: 21),
              Text(
                'الخدمات الدراسية',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 10),
              GridView.count(
                crossAxisCount: responsiveGridColumnCount(gridWidth, textScale),
                mainAxisSpacing: 8,
                crossAxisSpacing: 8,
                childAspectRatio: 1.12 / textScale,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                children: [
                  _AccountLink(
                    icon: Icons.assessment_outlined,
                    title: 'علاماتي',
                    subtitle: 'النتائج المعتمدة',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.marks),
                    unreadCount: widget.unreadByType['marks'] ?? 0,
                  ),
                  _AccountLink(
                    icon: Icons.campaign_outlined,
                    title: 'الإعلانات',
                    subtitle: 'تحديثات المركز',
                    gridStyle: true,
                    onTap: () =>
                        _openSection(context, StudentSection.announcements),
                    unreadCount: widget.unreadByType['announcement'] ?? 0,
                  ),
                  _AccountLink(
                    icon: Icons.receipt_long_outlined,
                    title: 'طلباتي',
                    subtitle: 'حالة التسجيل',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.requests),
                    unreadCount: widget.unreadByType['request'] ?? 0,
                  ),
                  _AccountLink(
                    icon: Icons.stars_rounded,
                    title: 'النقاط والرابح',
                    subtitle: 'رصيد المكافآت',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.rewards),
                    unreadCount: widget.unreadByType['reward'] ?? 0,
                  ),
                  _AccountLink(
                    icon: Icons.menu_book_outlined,
                    title: 'المواد المسجلة',
                    subtitle: subjects.isEmpty
                        ? 'لا توجد مواد'
                        : subjects.join('، '),
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.requests),
                  ),
                  _AccountLink(
                    icon: Icons.calendar_month_outlined,
                    title: 'جدول حصصي',
                    subtitle: 'مواعيد الصف والمواد',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.schedule),
                    unreadCount: widget.unreadByType['schedule'] ?? 0,
                  ),
                  _AccountLink(
                    icon: Icons.local_fire_department_outlined,
                    title: 'الستريك',
                    subtitle: 'الحضور والدرجات',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.streak),
                    unreadCount: widget.unreadByType['streak'] ?? 0,
                  ),
                  _AccountLink(
                    icon: Icons.tips_and_updates_outlined,
                    title: 'النصائح',
                    subtitle: 'إرشادات المعهد',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.tips),
                    unreadCount: widget.unreadByType['tips'] ?? 0,
                  ),
                ],
              ),
            ],
            if (isTeacher) ...[
              const SizedBox(height: 21),
              Text(
                'إدارة المحتوى التعليمي',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 10),
              GridView.count(
                crossAxisCount: responsiveGridColumnCount(gridWidth, textScale),
                mainAxisSpacing: 8,
                crossAxisSpacing: 8,
                childAspectRatio: 1.12 / textScale,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                children: [
                  _AccountLink(
                    icon: Icons.calendar_month_outlined,
                    title: 'جدول الحصص',
                    subtitle: 'إضافة وتعديل وحذف الحصص',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.schedule),
                  ),
                  _AccountLink(
                    icon: Icons.tips_and_updates_outlined,
                    title: 'النصائح الإرشادية',
                    subtitle: 'إضافة وتعديل وحذف النصائح',
                    gridStyle: true,
                    onTap: () => _openSection(context, StudentSection.tips),
                  ),
                ],
              ),
            ],
            _AccountLink(
              icon: Icons.settings_outlined,
              title: 'الإعدادات',
              subtitle: 'إدارة إشعارات التطبيق',
              onTap: () => _openSettings(context, isLoggedIn: true),
            ),
            const SizedBox(height: 14),
            if (_logoutError != null)
              education.ErrorBanner(
                message: _logoutError!,
                onRetry: _logout,
                onDismiss: () => setState(() => _logoutError = null),
              ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: _isLoggingOut ? null : _logout,
              icon: const Icon(Icons.logout_rounded),
              label: Text(
                _isLoggingOut ? 'جارٍ تسجيل الخروج...' : 'تسجيل الخروج',
              ),
              style: OutlinedButton.styleFrom(
                foregroundColor: EliteColors.red,
                minimumSize: const Size.fromHeight(50),
                side: BorderSide(color: EliteColors.red.withValues(alpha: .3)),
              ),
            ),
            const SizedBox(height: 18),
            const Center(
              child: Text(
                'مركز النخبة • مساحة الطالب',
                textDirection: TextDirection.ltr,
                style: TextStyle(
                  color: EliteColors.muted,
                  fontSize: 11,
                  letterSpacing: 1,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
        );
      },
    );
  }

  void _openSection(BuildContext context, StudentSection section) {
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    final textDirection = Directionality.of(context);
    Navigator.of(context).push(
      PageRouteBuilder<void>(
        transitionDuration: reduceMotion
            ? Duration.zero
            : const Duration(milliseconds: 220),
        reverseTransitionDuration: reduceMotion
            ? Duration.zero
            : const Duration(milliseconds: 180),
        pageBuilder: (_, _, _) => StudentContentScreen(
          section: section,
          isTeacher:
              widget.student?['role'] == 'teacher' ||
              widget.student?['isTeacher'] == true,
          onUnreadChanged: widget.onUnreadChanged,
        ),
        transitionsBuilder: (_, animation, _, child) {
          if (reduceMotion) return child;
          final begin = textDirection == TextDirection.rtl
              ? const Offset(-0.08, 0)
              : const Offset(0.08, 0);
          return FadeTransition(
            opacity: CurvedAnimation(
              parent: animation,
              curve: Curves.easeOutCubic,
            ),
            child: SlideTransition(
              position: Tween<Offset>(begin: begin, end: Offset.zero).animate(
                CurvedAnimation(parent: animation, curve: Curves.easeOutCubic),
              ),
              child: child,
            ),
          );
        },
      ),
    );
  }

  void _openSettings(BuildContext context, {required bool isLoggedIn}) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => NotificationSettingsScreen(isLoggedIn: isLoggedIn),
      ),
    );
  }
}

class _StudentIdCard extends StatelessWidget {
  const _StudentIdCard({required this.profile});

  final JsonMap profile;

  @override
  Widget build(BuildContext context) {
    final isTeacher =
        profile['role'] == 'teacher' || profile['isTeacher'] == true;
    return HoverDepth(
      depth: 10,
      child: TechnicalBackdrop(
        child: Padding(
          padding: const EdgeInsets.all(19),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const Icon(
                    Icons.badge_outlined,
                    color: EliteColors.gold,
                    size: 21,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      isTeacher ? 'بطاقة الأستاذ' : 'بطاقة الطالب',
                      textDirection: TextDirection.ltr,
                      style: const TextStyle(
                        color: EliteColors.goldPale,
                        fontSize: 11,
                        letterSpacing: 1.1,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  DataPill(
                    icon: isTeacher
                        ? Icons.school_rounded
                        : Icons.check_circle_outline,
                    label: isTeacher ? 'أستاذ معتمد' : 'اشتراك نشط',
                    color: isTeacher ? EliteColors.wine : EliteColors.green,
                  ),
                ],
              ),
              if (!isTeacher) ...[
                Builder(
                  builder: (context) {
                    final subjectScores = asJsonList(
                      profile['performanceBySubject'],
                    );
                    if (subjectScores.isEmpty) return const SizedBox.shrink();
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const SizedBox(height: 12),
                        const Text(
                          'تفوقك حسب المادة',
                          style: TextStyle(
                            color: EliteColors.goldPale,
                            fontSize: 11,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 7),
                        Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: subjectScores.map((item) {
                            final percentile = item['performancePercentile'];
                            return DataPill(
                              icon: Icons.subject_outlined,
                              label: percentile is num
                                  ? '${item['subject'] ?? 'مادة'}: أفَضَل من ${percentile.round()}٪'
                                  : item['subject'] as String? ?? 'مادة',
                              color: EliteColors.goldPale,
                            );
                          }).toList(),
                        ),
                      ],
                    );
                  },
                ),
              ],
              const SizedBox(height: 20),
              Row(
                children: [
                  Flexible(
                    child: Text(
                      profile['name'] as String? ??
                          profile['studentName'] as String? ??
                          'الطالب',
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 23,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  if (isTeacher) ...[
                    const SizedBox(width: 6),
                    const _RoleBadge(isTeacher: true),
                  ],
                  if (!isTeacher &&
                      profile['performancePercentile'] is num) ...[
                    const SizedBox(width: 6),
                    DataPill(
                      icon: Icons.emoji_events_outlined,
                      label:
                          'أفَضَل من ${(profile['performancePercentile'] as num).round()}٪ من المعهد',
                      color: EliteColors.goldPale,
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 4),
              Text(
                profile['email'] as String? ?? '',
                textDirection: TextDirection.ltr,
                style: const TextStyle(color: Colors.white70, fontSize: 12),
              ),
              const SizedBox(height: 16),
              const Divider(color: Colors.white24, height: 1),
              const SizedBox(height: 13),
              Row(
                children: [
                  const Icon(
                    Icons.school_outlined,
                    size: 16,
                    color: EliteColors.gold,
                  ),
                  const SizedBox(width: 7),
                  Text(
                    profile['grade'] as String? ?? 'الصف الدراسي',
                    style: const TextStyle(color: Colors.white, fontSize: 12),
                  ),
                  const Spacer(),
                  const Text(
                    'هوية موثقة',
                    textDirection: TextDirection.ltr,
                    style: TextStyle(
                      color: EliteColors.goldPale,
                      fontSize: 11,
                      letterSpacing: .9,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _AccountLink extends StatelessWidget {
  const _AccountLink({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.unreadCount = 0,
    this.gridStyle = false,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  final int unreadCount;
  final bool gridStyle;

  @override
  Widget build(BuildContext context) {
    if (gridStyle) {
      return HoverDepth(
        borderRadius: BorderRadius.circular(18),
        depth: 4,
        child: Card(
          margin: EdgeInsets.zero,
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Container(
                    width: 58,
                    height: 58,
                    decoration: BoxDecoration(
                      color: EliteColors.gold.withValues(alpha: .16),
                      borderRadius: BorderRadius.circular(18),
                    ),
                    child: Badge(
                      isLabelVisible: unreadCount > 0,
                      label: Text('$unreadCount'),
                      backgroundColor: EliteColors.red,
                      child: Icon(icon, size: 30, color: EliteColors.wine),
                    ),
                  ),
                  const SizedBox(height: 9),
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 14,
                    ),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    subtitle,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 10),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }
    return HoverDepth(
      borderRadius: BorderRadius.circular(18),
      depth: 4,
      child: Card(
        margin: const EdgeInsets.only(bottom: 8),
        child: ListTile(
          onTap: onTap,
          leading: Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: EliteColors.gold.withValues(alpha: .14),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Badge(
              isLabelVisible: unreadCount > 0,
              label: Text('$unreadCount'),
              backgroundColor: EliteColors.red,
              child: Icon(icon, size: 24, color: EliteColors.wine),
            ),
          ),
          title: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
          ),
          subtitle: Text(subtitle, style: const TextStyle(fontSize: 11)),
          trailing: const Icon(
            Icons.chevron_left_rounded,
            size: 20,
            color: EliteColors.muted,
          ),
        ),
      ),
    );
  }
}

enum StudentSection {
  marks,
  announcements,
  requests,
  rewards,
  schedule,
  streak,
  tips,
}

class StudentContentScreen extends StatefulWidget {
  const StudentContentScreen({
    required this.section,
    this.isTeacher = false,
    this.onUnreadChanged,
    super.key,
  });

  final StudentSection section;
  final bool isTeacher;
  final Future<void> Function()? onUnreadChanged;

  @override
  State<StudentContentScreen> createState() => _StudentContentScreenState();
}

class _StudentContentScreenState extends State<StudentContentScreen> {
  late Future<List<JsonMap>> _items;
  late String _selectedRewardsMonth;
  bool _isSavingTeacherContent = false;

  String get _title => switch (widget.section) {
    StudentSection.marks => 'علاماتي',
    StudentSection.announcements => 'إعلانات الإدارة',
    StudentSection.requests => 'طلباتي',
    StudentSection.rewards => 'نقاطي وحساب الرابح',
    StudentSection.schedule => 'جدول حصصي',
    StudentSection.streak => 'الستريك والمكافأة',
    StudentSection.tips => 'النصائح الإرشادية',
  };

  @override
  void initState() {
    super.initState();
    _selectedRewardsMonth = _monthKey(DateTime.now());
    _items = _loadAndMarkSectionRead();
  }

  String get _notificationType => switch (widget.section) {
    StudentSection.marks => 'marks',
    StudentSection.announcements => 'announcement',
    StudentSection.requests => 'request',
    StudentSection.rewards => 'reward',
    StudentSection.schedule => 'schedule',
    StudentSection.streak => 'streak',
    StudentSection.tips => 'tips',
  };

  Future<List<JsonMap>> _loadAndMarkSectionRead() async {
    final items = await _load();
    if (widget.isTeacher) return items;
    try {
      await EliteApi.instance.markNotificationSectionRead(_notificationType);
      await widget.onUnreadChanged?.call();
      if (widget.section == StudentSection.announcements) {
        return items
            .map((item) => <String, dynamic>{...item, 'isRead': true})
            .toList();
      }
    } on ApiException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(error.message)));
      }
    }
    return items;
  }

  Future<List<JsonMap>> _load() async {
    if (widget.section == StudentSection.rewards) {
      return [await EliteApi.instance.rewards(month: _selectedRewardsMonth)];
    }
    if ([
      StudentSection.schedule,
      StudentSection.streak,
      StudentSection.tips,
    ].contains(widget.section)) {
      final profile = await EliteApi.instance.profile();
      if (widget.section == StudentSection.schedule) {
        return asJsonList(
          profile['schedule'],
        ).map((item) => <String, dynamic>{...item}).toList();
      }
      if (widget.section == StudentSection.tips) {
        final tips = (profile['studyTips'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        if (tips.isEmpty) {
          final textTips = (profile['studyTips'] as List? ?? const [])
              .whereType<String>()
              .toList();
          return textTips
              .map((text) => <String, dynamic>{'text': text})
              .toList();
        }
        return tips;
      }
      return [
        <String, dynamic>{
          'attendanceStreak': profile['attendanceStreak'] ?? 0,
          'studyStreak': profile['studyStreak'] ?? 0,
          'studyStreakThreshold': profile['studyStreakThreshold'] ?? 95,
          'streakSettings': asJsonMap(profile['streakSettings']),
        },
      ];
    }
    final result = switch (widget.section) {
      StudentSection.marks => await EliteApi.instance.marks(),
      StudentSection.announcements => await EliteApi.instance.announcements(),
      StudentSection.requests => await EliteApi.instance.myRequests(),
      StudentSection.rewards => <String, dynamic>{},
      StudentSection.schedule => <String, dynamic>{},
      StudentSection.streak => <String, dynamic>{},
      StudentSection.tips => <String, dynamic>{},
    };
    return asJsonList(result['items']);
  }

  Future<void> _reload() async {
    final next = _loadAndMarkSectionRead();
    setState(() => _items = next);
    await next;
  }

  Future<void> _addOrEditTeacherEntry({int? index}) async {
    if (!widget.isTeacher ||
        ![
          StudentSection.schedule,
          StudentSection.tips,
        ].contains(widget.section)) {
      return;
    }
    final current = index == null
        ? null
        : await _items.then((items) => items[index]);
    final edited = widget.section == StudentSection.schedule
        ? await _editTeacherSchedule(current)
        : await _editTeacherTip(current);
    if (edited == null || !mounted) return;

    final items = await _items;
    final updated = [...items];
    if (index == null) {
      updated.add(edited);
    } else {
      updated[index] = edited;
    }
    await _saveTeacherEntries(updated);
  }

  Future<JsonMap?> _editTeacherTip(JsonMap? current) async {
    final titleController = TextEditingController(
      text: current?['title'] as String? ?? '',
    );
    final textController = TextEditingController(
      text: current?['text'] as String? ?? current?['message'] as String? ?? '',
    );
    try {
      return await showDialog<JsonMap>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(current == null ? 'إضافة نصيحة' : 'تعديل النصيحة'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: titleController,
                  maxLength: 100,
                  decoration: const InputDecoration(labelText: 'العنوان'),
                ),
                TextField(
                  controller: textController,
                  maxLength: 1000,
                  maxLines: 4,
                  decoration: const InputDecoration(labelText: 'النصيحة'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () {
                if (textController.text.trim().isEmpty) return;
                Navigator.of(dialogContext).pop({
                  if (titleController.text.trim().isNotEmpty)
                    'title': titleController.text.trim(),
                  'text': textController.text.trim(),
                });
              },
              child: const Text('حفظ'),
            ),
          ],
        ),
      );
    } finally {
      titleController.dispose();
      textController.dispose();
    }
  }

  Future<JsonMap?> _editTeacherSchedule(JsonMap? current) async {
    final catalog = await EliteApi.instance.catalog();
    if (!mounted) return null;
    final grades = asJsonList(
      catalog['grades'],
    ).where((grade) => grade['id'] is int && grade['title'] is String).toList();
    if (grades.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('لا توجد صفوف لإضافة حصة إليها.')),
      );
      return null;
    }
    final subjectController = TextEditingController(
      text: current?['subject'] as String? ?? '',
    );
    final dayController = TextEditingController(
      text: current?['day'] as String? ?? '',
    );
    final timeController = TextEditingController(
      text: current?['time'] as String? ?? '',
    );
    final teacherController = TextEditingController(
      text: current?['teacher'] as String? ?? '',
    );
    var selectedGradeId =
        current?['gradeId'] as int? ?? grades.first['id'] as int;
    try {
      return await showDialog<JsonMap>(
        context: context,
        builder: (dialogContext) => StatefulBuilder(
          builder: (dialogContext, setDialogState) => AlertDialog(
            title: Text(current == null ? 'إضافة حصة' : 'تعديل الحصة'),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  DropdownButtonFormField<int>(
                    initialValue: selectedGradeId,
                    decoration: const InputDecoration(labelText: 'الصف'),
                    items: grades
                        .map(
                          (grade) => DropdownMenuItem<int>(
                            value: grade['id'] as int,
                            child: Text(grade['title'] as String),
                          ),
                        )
                        .toList(),
                    onChanged: (value) {
                      if (value != null) {
                        setDialogState(() => selectedGradeId = value);
                      }
                    },
                  ),
                  TextField(
                    controller: subjectController,
                    maxLength: 100,
                    decoration: const InputDecoration(labelText: 'المادة'),
                  ),
                  TextField(
                    controller: dayController,
                    maxLength: 40,
                    decoration: const InputDecoration(labelText: 'اليوم'),
                  ),
                  TextField(
                    controller: timeController,
                    maxLength: 40,
                    decoration: const InputDecoration(labelText: 'الوقت'),
                  ),
                  TextField(
                    controller: teacherController,
                    maxLength: 100,
                    decoration: const InputDecoration(labelText: 'الأستاذ'),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: const Text('إلغاء'),
              ),
              FilledButton(
                onPressed: () {
                  if (subjectController.text.trim().isEmpty ||
                      dayController.text.trim().isEmpty ||
                      timeController.text.trim().isEmpty) {
                    return;
                  }
                  Navigator.of(dialogContext).pop({
                    'gradeId': selectedGradeId,
                    'subject': subjectController.text.trim(),
                    'day': dayController.text.trim(),
                    'time': timeController.text.trim(),
                    'teacher': teacherController.text.trim(),
                  });
                },
                child: const Text('حفظ'),
              ),
            ],
          ),
        ),
      );
    } finally {
      subjectController.dispose();
      dayController.dispose();
      timeController.dispose();
      teacherController.dispose();
    }
  }

  Future<void> _deleteTeacherEntry(int index) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('حذف العنصر؟'),
        content: const Text('لن يظهر هذا العنصر للطلاب بعد الحذف.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('حذف'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    final items = await _items;
    if (!mounted) return;
    final updated = [...items]..removeAt(index);
    await _saveTeacherEntries(updated);
  }

  Future<void> _saveTeacherEntries(List<JsonMap> items) async {
    setState(() => _isSavingTeacherContent = true);
    try {
      if (widget.section == StudentSection.schedule) {
        await EliteApi.instance.updateTeacherLearningContent(
          schedule: items
              .map(
                (item) => <String, dynamic>{
                  'gradeId': item['gradeId'],
                  'subject': item['subject'],
                  'day': item['day'],
                  'time': item['time'],
                  'teacher': item['teacher'] ?? '',
                },
              )
              .toList(),
        );
      } else {
        await EliteApi.instance.updateTeacherLearningContent(studyTips: items);
      }
      if (!mounted) return;
      await _reload();
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('تم حفظ التغييرات.')));
    } on ApiException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(error.message)));
      }
    } finally {
      if (mounted) setState(() => _isSavingTeacherContent = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(_title),
      actions:
          widget.isTeacher &&
              [
                StudentSection.schedule,
                StudentSection.tips,
              ].contains(widget.section)
          ? [
              IconButton(
                tooltip: 'إضافة عنصر',
                onPressed: _isSavingTeacherContent
                    ? null
                    : _addOrEditTeacherEntry,
                icon: const Icon(Icons.add_rounded),
              ),
            ]
          : null,
    ),
    body: Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(18, 12, 18, 10),
          child: TechnicalBackdrop(
            borderRadius: BorderRadius.circular(20),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  Container(
                    width: 42,
                    height: 42,
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: .1),
                      borderRadius: BorderRadius.circular(14),
                    ),
                    child: Icon(_sectionIcon, color: EliteColors.goldPale),
                  ),
                  const SizedBox(width: 11),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const SectionLabel('سجلات الطالب'),
                        const SizedBox(height: 3),
                        Text(
                          _title,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const Icon(
                    Icons.verified_user_outlined,
                    color: EliteColors.gold,
                    size: 20,
                  ),
                ],
              ),
            ),
          ),
        ),
        if (widget.section == StudentSection.rewards)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18),
            child: DropdownButtonFormField<String>(
              initialValue: _selectedRewardsMonth,
              decoration: const InputDecoration(labelText: 'الشهر'),
              items: List.generate(6, (index) {
                final date = DateTime.now();
                final month = DateTime(date.year, date.month - index, 1);
                final key = _monthKey(month);
                return DropdownMenuItem(value: key, child: Text(key));
              }),
              onChanged: (value) {
                if (value == null) return;
                setState(() {
                  _selectedRewardsMonth = value;
                  _items = _loadAndMarkSectionRead();
                });
              },
            ),
          ),
        Expanded(
          child: FutureBuilder<List<JsonMap>>(
            future: _items,
            builder: (context, snapshot) {
              if (snapshot.hasError) {
                return Center(
                  child: Padding(
                    padding: const EdgeInsets.all(22),
                    child: education.ErrorBanner(
                      message: snapshot.error is ApiException
                          ? (snapshot.error! as ApiException).message
                          : 'تعذر تحميل البيانات.',
                      onRetry: _reload,
                    ),
                  ),
                );
              }
              if (!snapshot.hasData) {
                return ListView(
                  padding: EdgeInsets.all(18),
                  children: const [education.ShimmerLoadingList(itemCount: 3)],
                );
              }
              final items = snapshot.data!;
              if (items.isEmpty) {
                final isMarks = widget.section == StudentSection.marks;
                return education.EmptyStatePlaceholder(
                  icon: isMarks
                      ? Icons.assessment_outlined
                      : Icons.inbox_outlined,
                  title: isMarks
                      ? 'لا توجد علامات منشورة'
                      : 'لا توجد عناصر حالياً',
                  message: isMarks
                      ? 'ستظهر نتائجك هنا بعد اعتمادها من إدارة المركز.'
                      : 'ستظهر التحديثات الجديدة هنا عند توفرها.',
                );
              }
              return ListView.separated(
                padding: const EdgeInsets.all(18),
                itemCount: items.length,
                separatorBuilder: (_, _) => const SizedBox(height: 9),
                itemBuilder: (context, index) =>
                    _contentCard(context, items[index], index),
              );
            },
          ),
        ),
      ],
    ),
  );

  IconData get _sectionIcon => switch (widget.section) {
    StudentSection.marks => Icons.auto_graph_rounded,
    StudentSection.announcements => Icons.campaign_outlined,
    StudentSection.requests => Icons.receipt_long_outlined,
    StudentSection.rewards => Icons.stars_rounded,
    StudentSection.schedule => Icons.calendar_month_outlined,
    StudentSection.streak => Icons.local_fire_department_outlined,
    StudentSection.tips => Icons.tips_and_updates_outlined,
  };

  Future<String?> _askForText(
    BuildContext context, {
    required String title,
    required String label,
  }) async {
    final controller = TextEditingController();
    try {
      return await showDialog<String>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(title),
          content: TextField(
            controller: controller,
            autofocus: true,
            maxLength: 1000,
            maxLines: 5,
            decoration: InputDecoration(labelText: label),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () =>
                  Navigator.of(dialogContext).pop(controller.text.trim()),
              child: const Text('إرسال'),
            ),
          ],
        ),
      );
    } finally {
      controller.dispose();
    }
  }

  Widget _rewardCard(BuildContext context, JsonMap item) {
    final points = asJsonMap(item['points']);
    final winner = asJsonMap(item['winnerAccount']);
    final metrics = asJsonMap(item['metrics']);
    final counts = asJsonMap(metrics['counts']);
    final streak = asJsonMap(item['streak']);
    final statement = asJsonMap(winner['statement']);
    final assignments = asJsonList(item['assignments']);
    final submissions = asJsonList(item['submissions']);
    final events = asJsonList(item['events']);
    final status = switch (winner['status']) {
      'review' => 'قيد مراجعة الإدارة — الاعتراض مفتوح 3 أيام',
      'approved' => 'معتمد بانتظار الصرف',
      'paid' => 'تم الصرف وتسجيل الاستلام',
      'credited' => 'رُحّل خصماً إلى الفاتورة',
      'expired' => 'انتهت مهلة استلامه',
      _ => 'الشهر جارٍ — لم يصدر الكشف',
    };
    final hasOpenStatement = winner['status'] == 'review';
    final reviewUntil = DateTime.tryParse(
      statement['reviewUntil'] as String? ?? '',
    );
    final canObject =
        hasOpenStatement &&
        reviewUntil != null &&
        DateTime.now().isBefore(reviewUntil);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(17),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                TweenAnimationBuilder<double>(
                  key: ValueKey('points-${points['balance']}'),
                  tween: Tween<double>(
                    begin: MediaQuery.disableAnimationsOf(context) ? 1 : 1.08,
                    end: 1,
                  ),
                  duration: MediaQuery.disableAnimationsOf(context)
                      ? Duration.zero
                      : const Duration(milliseconds: 260),
                  builder: (context, scale, child) => Transform.scale(
                    scale: scale,
                    alignment: AlignmentDirectional.centerStart,
                    child: child,
                  ),
                  child: Text(
                    'رصيد النقاط: ${points['balance'] ?? 0}',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  'المكتسب هذا الشهر: ${points['earnedThisMonth'] ?? 0} نقطة',
                ),
                const SizedBox(height: 10),
                Text(
                  'سلسلة الحضور والواجبات: ${streak['current'] ?? 0} حدث • إنجازات الأربع: ${streak['achieved'] ?? 0}',
                ),
                const Divider(height: 22),
                Text(
                  'حساب الرابح — ${winner['earned'] ?? 0} / ${winner['cap'] ?? 1500} ل.س',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 5),
                Text(status),
                if (item['cashConfigured'] != true) ...[
                  const SizedBox(height: 6),
                  const Text(
                    'سيُعلن المبلغ بعد اعتماد الإدارة لتوزيع المكافآت.',
                  ),
                ],
                const SizedBox(height: 10),
                Text(
                  'الحضور: ${((metrics['attendanceRate'] as num? ?? 0) * 100).round()}٪ • الواجبات: ${((metrics['homeworkRate'] as num? ?? 0) * 100).round()}٪ • النتائج: ${((metrics['resultRate'] as num? ?? 0) * 100).round()}٪',
                ),
                Text(
                  'الأحداث المؤكدة: حضور ${counts['attendance'] ?? 0}، واجبات ${counts['homework'] ?? 0}، نتائج ${counts['results'] ?? 0}، إحالات ${counts['referral'] ?? 0}',
                ),
                const SizedBox(height: 10),
                for (final progress in [
                  (
                    'الحضور',
                    (metrics['attendanceRate'] as num? ?? 0).toDouble(),
                  ),
                  (
                    'الواجبات',
                    (metrics['homeworkRate'] as num? ?? 0).toDouble(),
                  ),
                  ('النتائج', (metrics['resultRate'] as num? ?? 0).toDouble()),
                ]) ...[
                  Text(
                    progress.$1,
                    style: Theme.of(context).textTheme.labelSmall,
                  ),
                  const SizedBox(height: 4),
                  TweenAnimationBuilder<double>(
                    tween: Tween<double>(
                      begin: 0,
                      end: progress.$2.clamp(0.0, 1.0).toDouble(),
                    ),
                    duration: MediaQuery.disableAnimationsOf(context)
                        ? Duration.zero
                        : const Duration(milliseconds: 520),
                    curve: Curves.easeOutCubic,
                    builder: (context, value, _) => ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: LinearProgressIndicator(
                        value: value,
                        minHeight: 7,
                        backgroundColor: EliteColors.line,
                        color: progress.$2 >= .75
                            ? EliteColors.green
                            : progress.$2 >= .5
                            ? EliteColors.gold
                            : EliteColors.red,
                      ),
                    ),
                  ),
                  const SizedBox(height: 7),
                ],
                if (canObject)
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: TextButton.icon(
                      onPressed: () async {
                        final reason = await _askForText(
                          context,
                          title: 'اعتراض على كشف ${item['month']}',
                          label: 'سبب الاعتراض',
                        );
                        if (reason == null || reason.trim().length < 5) return;
                        try {
                          await EliteApi.instance.objectToRewardStatement(
                            month: item['month'] as String,
                            reason: reason,
                          );
                          await _reload();
                        } on ApiException catch (error) {
                          if (!context.mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(error.message)),
                          );
                        }
                      },
                      icon: const Icon(Icons.report_gmailerrorred_outlined),
                      label: const Text('تقديم اعتراض خلال المهلة'),
                    ),
                  ),
                if (statement['objection'] != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    'حالة الاعتراض: ${asJsonMap(statement['objection'])['status'] == 'open' ? 'قيد المراجعة' : 'تم الرد'}',
                  ),
                  Text(
                    asJsonMap(statement['objection'])['response'] as String? ??
                        '',
                  ),
                ],
              ],
            ),
          ),
        ),
        if ((item['referralCode'] as String? ?? '').isNotEmpty)
          Card(
            child: ListTile(
              leading: const Icon(
                Icons.card_giftcard_outlined,
                color: EliteColors.wine,
              ),
              title: const Text('رمز الإحالة الخاص بك'),
              subtitle: Text(item['referralCode'] as String),
              trailing: IconButton(
                tooltip: 'نسخ رمز الإحالة',
                onPressed: () async {
                  await Clipboard.setData(
                    ClipboardData(text: item['referralCode'] as String),
                  );
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('تم نسخ رمز الإحالة')),
                  );
                },
                icon: const Icon(Icons.copy_rounded),
              ),
            ),
          ),
        if (events.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(
            'تفاصيل الأحداث المحتسبة',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 5),
          ...events.reversed.take(60).toList().asMap().entries.map((entry) {
            final event = entry.value;
            final index = entry.key;
            final label = switch (event['type']) {
              'attendance' => 'حضور مؤكد',
              'homework' => 'واجب معتمد في موعده',
              'results' => 'نتيجة اختبار مرصودة',
              'referral' => 'إحالة ناجحة',
              _ => 'حدث مؤكد',
            };
            return education.StaggeredReveal(
              index: index,
              duration: const Duration(milliseconds: 280),
              child: Card(
                child: ListTile(
                  leading: const Icon(
                    Icons.verified_outlined,
                    color: EliteColors.green,
                  ),
                  title: Text(label),
                  subtitle: Text(_formatDate(event['occurredAt'])),
                  trailing: Text('+${event['points'] ?? 0} نقطة'),
                ),
              ),
            );
          }),
          if (events.length > 60) Text('يعرض آخر 60 حدثاً من هذا الشهر.'),
        ],
        if (assignments.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(
            'الواجبات المنشورة',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 6),
          ...assignments.asMap().entries.map((entry) {
            final assignment = entry.value;
            final index = entry.key;
            final assignmentId = assignment['id'] as String? ?? '';
            final submission = submissions.cast<JsonMap?>().firstWhere(
              (entry) => entry?['assignmentId'] == assignmentId,
              orElse: () => null,
            );
            final submissionStatus = submission?['status'] as String?;
            return education.StaggeredReveal(
              index: index,
              duration: const Duration(milliseconds: 300),
              child: Card(
                child: ListTile(
                  title: Text(assignment['title'] as String? ?? 'واجب'),
                  subtitle: Text(
                    '${assignment['subject'] ?? ''} • آخر موعد ${_formatDate(assignment['dueAt'])}${submissionStatus == null ? '' : ' • ${switch (submissionStatus) {
                            'approved' => 'معتمد',
                            'rejected' => 'يحتاج إلى مراجعة',
                            _ => 'قيد اعتماد المعلم',
                          }}'}',
                  ),
                  trailing: submissionStatus == 'approved'
                      ? const Icon(Icons.check_circle, color: EliteColors.green)
                      : IconButton(
                          tooltip: 'تسليم الواجب',
                          onPressed: () async {
                            final text = await _askForText(
                              context,
                              title: 'تسليم ${assignment['title']}',
                              label: 'اكتب إجابتك أو وصف التسليم',
                            );
                            if (text == null || text.trim().isEmpty) return;
                            try {
                              await EliteApi.instance.submitHomework(
                                assignmentId: assignmentId,
                                text: text,
                              );
                              await _reload();
                            } on ApiException catch (error) {
                              if (!context.mounted) return;
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(content: Text(error.message)),
                              );
                            }
                          },
                          icon: const Icon(Icons.upload_file_outlined),
                        ),
                ),
              ),
            );
          }),
        ],
      ],
    );
  }

  Widget _teacherEntryActions(int index) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      IconButton(
        tooltip: 'تعديل',
        visualDensity: VisualDensity.compact,
        onPressed: _isSavingTeacherContent
            ? null
            : () => _addOrEditTeacherEntry(index: index),
        icon: const Icon(Icons.edit_outlined),
      ),
      IconButton(
        tooltip: 'حذف',
        visualDensity: VisualDensity.compact,
        onPressed: _isSavingTeacherContent
            ? null
            : () => _deleteTeacherEntry(index),
        icon: const Icon(Icons.delete_outline_rounded),
      ),
    ],
  );

  Widget _contentCard(BuildContext context, JsonMap item, int index) {
    switch (widget.section) {
      case StudentSection.schedule:
        return Card(
          child: ListTile(
            leading: const Icon(
              Icons.schedule_rounded,
              color: EliteColors.wine,
            ),
            title: Text(item['subject'] as String? ?? 'الحصة'),
            subtitle: Text(
              [
                item['day'] as String? ?? '',
                item['time'] as String? ?? '',
                item['teacher'] as String? ?? '',
              ].where((value) => value.trim().isNotEmpty).join(' • '),
            ),
            trailing: widget.isTeacher ? _teacherEntryActions(index) : null,
          ),
        );
      case StudentSection.tips:
        return Card(
          child: ListTile(
            leading: const Icon(
              Icons.lightbulb_outline_rounded,
              color: EliteColors.gold,
            ),
            title: Text(
              item['title'] as String? ?? 'نصيحة إرشادية',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            subtitle: Text(
              item['text'] as String? ??
                  item['message'] as String? ??
                  'تابع نصائح المعهد لتحسين أدائك.',
            ),
            trailing: widget.isTeacher ? _teacherEntryActions(index) : null,
          ),
        );
      case StudentSection.streak:
        final attendanceStreak = item['attendanceStreak'] as num? ?? 0;
        final studyStreak = item['studyStreak'] as num? ?? 0;
        final threshold = item['studyStreakThreshold'] as num? ?? 95;
        final streakSettings = asJsonMap(item['streakSettings']);
        final attendanceTarget =
            (streakSettings['attendanceTargetDays'] as num? ?? 7).round();
        final studyTarget = (streakSettings['studyTargetCount'] as num? ?? 3)
            .round();
        final reward = (streakSettings['rewardSYP'] as num? ?? 0).round();
        final attendanceReached = attendanceStreak.round() >= attendanceTarget;
        final studyReached = studyStreak.round() >= studyTarget;
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(
                      Icons.local_fire_department_rounded,
                      color: EliteColors.wine,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'سلسلة التقدم',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                    DataPill(
                      icon: attendanceReached
                          ? Icons.verified_rounded
                          : Icons.hourglass_bottom_rounded,
                      label: attendanceReached
                          ? 'اكتملت السلسلة'
                          : 'قيد التقدم',
                      color: attendanceReached
                          ? EliteColors.green
                          : EliteColors.gold,
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Text('الحضور المتواصل: ${attendanceStreak.round()} يوم'),
                Text('المذاكرات فوق $threshold٪: ${studyStreak.round()}'),
                const SizedBox(height: 12),
                Text('الهدف الإداري للحضور: $attendanceTarget يوم'),
                Text('الهدف الإداري للعلامات: $studyTarget مذاكرة'),
                if (reward > 0) ...[
                  const SizedBox(height: 12),
                  Text(
                    'مكافأة نهاية السلسلة: $reward ل.س',
                    style: Theme.of(context).textTheme.titleSmall?.copyWith(
                      color: EliteColors.wine,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ] else
                  const Text(
                    'المكافأة المالية تُحدّث من إدارة المركز.',
                    style: TextStyle(color: EliteColors.muted),
                  ),
                if (attendanceReached && studyReached) ...[
                  const SizedBox(height: 10),
                  const Text(
                    'سلسلتك مكتملة — مبروك تقدمك.',
                    style: TextStyle(
                      color: EliteColors.green,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ],
              ],
            ),
          ),
        );
      case StudentSection.marks:
        final score = item['score'] ?? '—';
        final maxScore = item['maxScore'] ?? '—';
        final numericScore = num.tryParse(score.toString());
        final numericMax = num.tryParse(maxScore.toString());
        final percentage =
            numericScore != null && numericMax != null && numericMax > 0
            ? (numericScore / numericMax).clamp(0, 1).toDouble()
            : null;
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(
                      Icons.auto_graph_rounded,
                      color: EliteColors.wine,
                      size: 22,
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            item['subject'] as String? ?? '',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                          Text(
                            '${item['exam'] ?? ''}  •  ${item['term'] ?? ''}',
                            style: Theme.of(context).textTheme.bodyMedium,
                          ),
                          Text(
                            item['date'] as String? ?? '',
                            style: Theme.of(context).textTheme.bodyMedium,
                          ),
                        ],
                      ),
                    ),
                    Text(
                      '$score / $maxScore',
                      textDirection: TextDirection.ltr,
                      style: const TextStyle(
                        color: EliteColors.wine,
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ],
                ),
                if (percentage != null) ...[
                  const SizedBox(height: 12),
                  TweenAnimationBuilder<double>(
                    tween: Tween<double>(begin: 0, end: percentage),
                    duration: MediaQuery.disableAnimationsOf(context)
                        ? Duration.zero
                        : const Duration(milliseconds: 520),
                    curve: Curves.easeOutCubic,
                    builder: (context, value, _) => ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: LinearProgressIndicator(
                        value: value,
                        minHeight: 7,
                        backgroundColor: EliteColors.line,
                        color: percentage >= .75
                            ? EliteColors.green
                            : percentage >= .5
                            ? EliteColors.gold
                            : EliteColors.red,
                      ),
                    ),
                  ),
                  const SizedBox(height: 5),
                  Text(
                    '${(percentage * 100).round()}٪',
                    textDirection: TextDirection.ltr,
                    style: Theme.of(context).textTheme.labelSmall,
                  ),
                ],
              ],
            ),
          ),
        );
      case StudentSection.rewards:
        return _rewardCard(context, item);
      case StudentSection.announcements:
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(
                      Icons.campaign_outlined,
                      color: EliteColors.wine,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _formatDate(item['createdAt']),
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                    ),
                    if (item['isRead'] != true)
                      const DataPill(
                        icon: Icons.circle,
                        label: 'جديد',
                        color: EliteColors.green,
                      ),
                  ],
                ),
                const SizedBox(height: 11),
                Text(
                  item['text'] as String? ?? '',
                  style: Theme.of(context).textTheme.bodyLarge,
                ),
                if (item['isRead'] != true &&
                    (item['notificationId'] as String? ?? '').isNotEmpty)
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: TextButton(
                      onPressed: () async {
                        try {
                          await EliteApi.instance.markNotificationRead(
                            item['notificationId'] as String,
                          );
                          if (mounted) {
                            setState(() => _items = _loadAndMarkSectionRead());
                          }
                          await widget.onUnreadChanged?.call();
                        } on ApiException catch (error) {
                          if (!context.mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(error.message)),
                          );
                        }
                      },
                      child: const Text('تحديد كمقروء'),
                    ),
                  ),
              ],
            ),
          ),
        );
      case StudentSection.requests:
        final status = item['status'] as String? ?? 'pending';
        final statusLabel = switch (status) {
          'approved' => 'تمت الموافقة',
          'rejected' => 'مرفوض',
          _ => 'قيد المراجعة',
        };
        final statusColor = status == 'approved'
            ? EliteColors.green
            : status == 'rejected'
            ? EliteColors.red
            : EliteColors.gold;
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        item['gradeTitle'] as String? ?? 'طلب تسجيل',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                    DataPill(
                      icon: Icons.circle,
                      label: statusLabel,
                      color: statusColor,
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  (item['subjects'] as List? ?? const []).join('، '),
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
                if ((item['statusMessage'] as String? ?? '').isNotEmpty) ...[
                  const SizedBox(height: 7),
                  Text(
                    item['statusMessage'] as String,
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                ],
                const SizedBox(height: 7),
                Text(
                  'تاريخ الطلب: ${_formatDate(item['createdAt'])}',
                  style: Theme.of(context).textTheme.labelSmall,
                ),
              ],
            ),
          ),
        );
    }
  }
}

class _SignInPrompt extends StatelessWidget {
  const _SignInPrompt({required this.onLogin});

  final VoidCallback onLogin;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(28),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 76,
            height: 76,
            decoration: BoxDecoration(
              color: EliteColors.gold.withValues(alpha: .15),
              borderRadius: BorderRadius.circular(26),
            ),
            child: const Icon(
              Icons.lock_person_outlined,
              color: EliteColors.wine,
              size: 36,
            ),
          ),
          const SizedBox(height: 17),
          Text(
            'موجز خاص بالطلاب',
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: 6),
          Text(
            'سجّل الدخول لمتابعة مجتمع الطلاب والمشاركة فيه.',
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodyMedium,
          ),
          const SizedBox(height: 17),
          FilledButton(onPressed: onLogin, child: const Text('تسجيل الدخول')),
        ],
      ),
    ),
  );
}

class _EmptyStudentState extends StatelessWidget {
  const _EmptyStudentState({
    required this.icon,
    required this.title,
    required this.message,
  });

  final IconData icon;
  final String title;
  final String message;

  @override
  Widget build(BuildContext context) => education.EmptyStatePlaceholder(
    icon: icon,
    title: title,
    message: message,
  );
}

String _formatDate(Object? value) {
  final date = DateTime.tryParse(value as String? ?? '')?.toLocal();
  if (date == null) return '';
  return '${date.year}/${date.month.toString().padLeft(2, '0')}/${date.day.toString().padLeft(2, '0')}';
}

String _monthKey(DateTime date) =>
    '${date.year}-${date.month.toString().padLeft(2, '0')}';
