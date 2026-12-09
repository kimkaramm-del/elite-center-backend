import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';

import 'data/api_client.dart';
import 'data/firebase_messaging_service.dart';
import 'data/google_auth_service.dart';
import 'data/notification_permission.dart';
import 'data/remote_config_service.dart' hide JsonMap;
import 'screens/auth_screens.dart';
import 'screens/home_screen.dart';
import 'screens/student_screens.dart';
import 'theme.dart';
import 'widgets/education_widgets.dart' as education;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  await RemoteConfigService.instance.initialize();
  try {
    await FirebaseMessagingService.initialize();
  } on FirebaseException catch (error) {
    debugPrint('Firebase initialization failed: $error');
  }
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: EliteColors.paper,
      statusBarIconBrightness: Brightness.dark,
      systemNavigationBarColor: EliteColors.paper,
      systemNavigationBarIconBrightness: Brightness.dark,
    ),
  );
  runApp(const EliteCenterApp());
}

class EliteCenterApp extends StatefulWidget {
  const EliteCenterApp({super.key});

  @override
  State<EliteCenterApp> createState() => _EliteCenterAppState();
}

class _EliteCenterAppState extends State<EliteCenterApp> {
  JsonMap? _student;
  String? _startupError;
  bool _isRestoring = true;

  @override
  void initState() {
    super.initState();
    _restoreSession();
  }

  Future<void> _restoreSession({bool showLoading = false}) async {
    if (showLoading && mounted) setState(() => _isRestoring = true);
    try {
      _student = await EliteApi.instance.restoreSession();
      _startupError = null;
    } on ApiException catch (error) {
      _startupError = error.message;
    }
    if (mounted) setState(() => _isRestoring = false);
  }

  Future<void> _login(BuildContext context) async {
    final student = await Navigator.of(context).push<JsonMap>(
      MaterialPageRoute<JsonMap>(builder: (_) => const LoginScreen()),
    );
    if (student != null && mounted) {
      setState(() {
        _student = student;
        _startupError = null;
      });
      if (!context.mounted) return;
      try {
        if (await NotificationPermission.isEnabled()) return;
      } on FirebaseException catch (error) {
        if (!context.mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'تعذر التحقق من أذونات الإشعارات: ${error.message ?? error.code}',
            ),
          ),
        );
        return;
      } on PlatformException catch (error) {
        if (!context.mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'تعذر التحقق من أذونات الإشعارات: ${error.message ?? error.code}',
            ),
          ),
        );
        return;
      }
      if (!context.mounted) return;
      final allowNotifications = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('تفعيل الإشعارات؟'),
          content: const Text(
            'يمكن للإشعارات تنبيهك بالنتائج والإعلانات والتحديثات المهمة.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('لاحقاً'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('تفعيل الإشعارات'),
            ),
          ],
        ),
      );
      if (allowNotifications == true) {
        await NotificationPermission.requestOnce();
      }
    }
  }

  Future<void> _logout() async {
    final installationId =
        await FirebaseMessagingService.readInstallationId() ??
        await FirebaseMessagingService.currentInstallationIdIfAuthorized();
    await EliteApi.instance.logout(firebaseInstallationId: installationId);
    await GoogleAuthService.signOut();
    if (mounted) {
      setState(() {
        _student = null;
        _startupError = null;
      });
    }
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'مركز النخبة',
    debugShowCheckedModeBanner: false,
    theme: buildEliteTheme(),
    darkTheme: buildEliteDarkTheme(),
    themeMode: ThemeMode.light,
    locale: const Locale('ar'),
    supportedLocales: const [Locale('ar'), Locale('en')],
    localizationsDelegates: GlobalMaterialLocalizations.delegates,
    builder: (context, child) => Column(
      children: [
        Expanded(child: child ?? const SizedBox.shrink()),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: Text(
              '𝐃𝐞𝐯𝐞𝐥𝐨𝐩𝐞𝐝 𝐛𝐲 𝐒𝐯𝐒-𝐓𝐄𝐂',
              textAlign: TextAlign.center,
              style: Theme.of(
                context,
              ).textTheme.labelSmall?.copyWith(color: EliteColors.muted),
            ),
          ),
        ),
      ],
    ),
    home: _isRestoring
        ? const _StartupScreen()
        : _HomeShell(
            student: _student,
            startupError: _startupError,
            onLogin: _login,
            onLogout: _logout,
            onRetryStartup: () => _restoreSession(showLoading: true),
          ),
  );
}

class _StartupScreen extends StatelessWidget {
  const _StartupScreen();

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 82,
            height: 82,
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: const LinearGradient(
                begin: Alignment.topRight,
                end: Alignment.bottomLeft,
                colors: [EliteColors.goldPale, EliteColors.gold],
              ),
              boxShadow: [
                BoxShadow(
                  color: EliteColors.wine.withValues(alpha: .18),
                  blurRadius: 28,
                  offset: const Offset(0, 12),
                ),
              ],
            ),
            child: Container(
              padding: const EdgeInsets.all(15),
              decoration: const BoxDecoration(
                color: EliteColors.wine,
                shape: BoxShape.circle,
              ),
              child: ClipOval(
                child: Image.asset(
                  'assets/elite-logo.webp',
                  fit: BoxFit.cover,
                  errorBuilder: (_, _, _) => const Icon(
                    Icons.school_rounded,
                    color: EliteColors.gold,
                    size: 40,
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 17),
          const Text(
            'مركز النخبة',
            style: TextStyle(
              color: EliteColors.ink,
              fontSize: 20,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 5),
          const Text(
            'تهيئة مساحة التعلم الآمنة',
            style: TextStyle(color: EliteColors.muted, fontSize: 12),
          ),
          const SizedBox(height: 18),
          const SizedBox(
            width: 22,
            height: 22,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: EliteColors.gold,
            ),
          ),
        ],
      ),
    ),
  );
}

class _HomeShell extends StatefulWidget {
  const _HomeShell({
    required this.student,
    required this.startupError,
    required this.onLogin,
    required this.onLogout,
    required this.onRetryStartup,
  });

  final JsonMap? student;
  final String? startupError;
  final Future<void> Function(BuildContext context) onLogin;
  final Future<void> Function() onLogout;
  final Future<void> Function() onRetryStartup;

  @override
  State<_HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<_HomeShell> with WidgetsBindingObserver {
  int _selectedIndex = 0;
  int _unreadNotifications = 0;
  Map<String, int> _unreadByType = {};
  bool _showStartupError = true;
  late final StreamSubscription<RemoteMessage> _foregroundSubscription;
  late final StreamSubscription<String> _installationSubscription;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (widget.student != null) _loadUnreadNotifications();
    _foregroundSubscription = FirebaseMessagingService.foregroundMessages
        .listen(_showNotification);
    _installationSubscription = FirebaseMessagingService.installationIds.listen(
      (_) => _registerNotificationDevice(),
    );
    if (widget.student != null) _registerNotificationDevice();
  }

  @override
  void didUpdateWidget(covariant _HomeShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.student == null && widget.student != null) {
      _loadUnreadNotifications();
      _registerNotificationDevice();
    } else if (oldWidget.student != null && widget.student == null) {
      setState(() {
        _unreadNotifications = 0;
        _unreadByType = {};
      });
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && widget.student != null) {
      _loadUnreadNotifications();
    }
  }

  Future<void> _loadUnreadNotifications() async {
    try {
      final result = await EliteApi.instance.notifications();
      if (!mounted) return;
      final unreadByType = <String, int>{};
      for (final item in asJsonList(result['items'])) {
        if (item['isRead'] == true) continue;
        final type = item['type'];
        if (type is String) {
          unreadByType.update(type, (count) => count + 1, ifAbsent: () => 1);
        }
      }
      setState(() {
        _unreadNotifications = result['unreadCount'] as int? ?? 0;
        _unreadByType = unreadByType;
      });
    } on ApiException catch (error) {
      debugPrint(
        'Unread notifications could not be refreshed: ${error.message}',
      );
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _foregroundSubscription.cancel();
    _installationSubscription.cancel();
    super.dispose();
  }

  Future<void> _registerNotificationDevice() async {
    if (!EliteApi.instance.hasSession) return;
    try {
      final installationId =
          await FirebaseMessagingService.currentInstallationIdIfAuthorized();
      if (installationId == null || !mounted) return;
      await EliteApi.instance.registerNotificationDevice(installationId);
    } on ApiException catch (error) {
      debugPrint('Notification device registration failed: ${error.message}');
    }
  }

  void _showNotification(RemoteMessage message) {
    unawaited(_loadUnreadNotifications());
    final title = message.notification?.title;
    final body = message.notification?.body;
    final text = [
      title,
      body,
    ].whereType<String>().where((part) => part.isNotEmpty).join('\n');
    if (text.isEmpty || !mounted) return;
    unawaited(
      NotificationPermission.showLocalNotification(
        title: title ?? 'مركز النخبة',
        body: body ?? text,
      ),
    );
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      HomeScreen(
        student: widget.student,
        onOpenStudentArea: () {
          if (widget.student == null) {
            widget.onLogin(context);
          } else {
            setState(() => _selectedIndex = 3);
          }
        },
        onOpenCatalog: () => setState(() => _selectedIndex = 1),
      ),
      const CatalogScreen(),
      FeedScreen(
        student: widget.student,
        onLogin: () => widget.onLogin(context),
      ),
      AccountScreen(
        student: widget.student,
        unreadByType: _unreadByType,
        onLogin: () => widget.onLogin(context),
        onLogout: widget.onLogout,
        onUnreadChanged: _loadUnreadNotifications,
      ),
    ];

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            if (widget.startupError != null && _showStartupError)
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 8, 14, 2),
                child: education.ErrorBanner(
                  message: widget.startupError!,
                  onRetry: widget.onRetryStartup,
                  onDismiss: () => setState(() => _showStartupError = false),
                ),
              ),
            Expanded(
              child: IndexedStack(index: _selectedIndex, children: pages),
            ),
          ],
        ),
      ),
      bottomNavigationBar: _EliteNavigationBar(
        selectedIndex: _selectedIndex,
        unreadNotifications: _unreadNotifications,
        onSelected: (index) {
          if (index == _selectedIndex) return;
          HapticFeedback.selectionClick();
          setState(() => _selectedIndex = index);
        },
      ),
    );
  }
}

class _EliteNavigationBar extends StatelessWidget {
  const _EliteNavigationBar({
    required this.selectedIndex,
    required this.unreadNotifications,
    required this.onSelected,
  });

  final int selectedIndex;
  final int unreadNotifications;
  final ValueChanged<int> onSelected;

  @override
  Widget build(BuildContext context) => SafeArea(
    top: false,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(14, 7, 14, 9),
      child: Container(
        decoration: BoxDecoration(
          color: EliteColors.surface,
          borderRadius: BorderRadius.circular(25),
          border: Border.all(color: EliteColors.line.withValues(alpha: .9)),
          boxShadow: [
            BoxShadow(
              color: EliteColors.deepWine.withValues(alpha: .09),
              blurRadius: 26,
              offset: const Offset(0, 9),
            ),
            BoxShadow(
              color: Colors.white.withValues(alpha: .8),
              blurRadius: 1,
              offset: const Offset(0, -1),
            ),
          ],
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(25),
          child: NavigationBar(
            height: 74,
            elevation: 0,
            backgroundColor: Colors.transparent,
            surfaceTintColor: Colors.transparent,
            shadowColor: Colors.transparent,
            indicatorColor: EliteColors.goldPale.withValues(alpha: .9),
            selectedIndex: selectedIndex,
            labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
            animationDuration: const Duration(milliseconds: 320),
            onDestinationSelected: onSelected,
            destinations: [
              const NavigationDestination(
                icon: Icon(Icons.home_outlined),
                selectedIcon: Icon(Icons.home_rounded),
                label: 'الرئيسية',
              ),
              const NavigationDestination(
                icon: Icon(Icons.auto_stories_outlined),
                selectedIcon: Icon(Icons.auto_stories_rounded),
                label: 'المواد',
              ),
              const NavigationDestination(
                icon: Icon(Icons.forum_outlined),
                selectedIcon: Icon(Icons.forum_rounded),
                label: 'الموجز',
              ),
              NavigationDestination(
                icon: Badge(
                  isLabelVisible: unreadNotifications > 0,
                  label: Text('$unreadNotifications'),
                  child: const Icon(Icons.person_outline_rounded),
                ),
                selectedIcon: Badge(
                  isLabelVisible: unreadNotifications > 0,
                  label: Text('$unreadNotifications'),
                  child: const Icon(Icons.person_rounded),
                ),
                label: 'حسابي',
              ),
            ],
          ),
        ),
      ),
    ),
  );
}
