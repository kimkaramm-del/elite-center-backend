import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../firebase_options.dart';
import 'firebase_service.dart';
import 'remote_config_service.dart';

@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  await RemoteConfigService.instance.initialize();
  if (EliteFirebaseOptions.isConfigured) {
    await FirebaseService.initialize();
  }
}

class FirebaseMessagingService {
  FirebaseMessagingService._();

  static const _installationIdKey = 'elite-center:firebase-installation-id';
  static const _storage = FlutterSecureStorage();
  static final _foregroundMessages =
      StreamController<RemoteMessage>.broadcast();
  static final _installationIds = StreamController<String>.broadcast();
  static Completer<String>? _registrationCompleter;
  static Future<String?>? _installationIdRequest;

  static bool _initialized = false;

  static bool get isInitialized => _initialized;
  static Stream<RemoteMessage> get foregroundMessages =>
      _foregroundMessages.stream;
  static Stream<String> get installationIds => _installationIds.stream;

  static Future<bool> initialize() async {
    if (_initialized) return true;
    if (!EliteFirebaseOptions.isConfigured) {
      debugPrint(
        'Firebase is not configured. Add the FIREBASE_* Dart defines to enable FCM.',
      );
      return false;
    }

    await FirebaseService.initialize();
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
    FirebaseMessaging.onMessage.listen(
      _foregroundMessages.add,
      onError: (Object error, StackTrace stackTrace) {
        debugPrint('Firebase foreground message stream failed: $error');
      },
    );
    FirebaseMessaging.instance.onRegistered.listen(
      (installationId) {
        _saveInstallationId(installationId).then((_) {
          _installationIds.add(installationId);
          final completer = _registrationCompleter;
          if (completer != null && !completer.isCompleted) {
            completer.complete(installationId);
          }
        }, onError: (Object error, StackTrace stackTrace) {
          debugPrint('Firebase installation ID could not be saved: $error');
        });
      },
      onError: (Object error, StackTrace stackTrace) {
        debugPrint('Firebase installation registration failed: $error');
      },
    );
    _initialized = true;
    return true;
  }

  static Future<AuthorizationStatus?> requestPermission() async {
    if (!_initialized) return null;

    final settings = await FirebaseMessaging.instance.requestPermission(
      alert: true,
      badge: true,
      sound: true,
    );
    if (settings.authorizationStatus == AuthorizationStatus.authorized ||
        settings.authorizationStatus == AuthorizationStatus.provisional) {
      await FirebaseMessaging.instance.register();
    }
    return settings.authorizationStatus;
  }

  static Future<void> refreshTokenIfAuthorized() async {
    if (!_initialized) return;

    final settings = await FirebaseMessaging.instance.getNotificationSettings();
    if (settings.authorizationStatus != AuthorizationStatus.authorized &&
        settings.authorizationStatus != AuthorizationStatus.provisional) {
      return;
    }

    await FirebaseMessaging.instance.register();
  }

  static Future<String?> readInstallationId() =>
      _storage.read(key: _installationIdKey);

  static Future<String?> currentInstallationIdIfAuthorized() {
    final existingRequest = _installationIdRequest;
    if (existingRequest != null) return existingRequest;

    final request = _loadCurrentInstallationIdIfAuthorized();
    _installationIdRequest = request;
    return request.whenComplete(() {
      if (identical(_installationIdRequest, request)) {
        _installationIdRequest = null;
      }
    });
  }

  static Future<String?> _loadCurrentInstallationIdIfAuthorized() async {
    if (!_initialized) return null;

    final settings = await FirebaseMessaging.instance.getNotificationSettings();
    if (settings.authorizationStatus != AuthorizationStatus.authorized &&
        settings.authorizationStatus != AuthorizationStatus.provisional) {
      return null;
    }

    final cachedId = await readInstallationId();
    if (cachedId != null) {
      await FirebaseMessaging.instance.register();
      return cachedId;
    }

    final completer = Completer<String>();
    _registrationCompleter = completer;
    try {
      await FirebaseMessaging.instance.register();
      return await completer.future.timeout(const Duration(seconds: 10));
    } on TimeoutException {
      return null;
    } finally {
      if (identical(_registrationCompleter, completer)) {
        _registrationCompleter = null;
      }
    }
  }

  static Future<void> _saveInstallationId(String installationId) =>
      _storage.write(key: _installationIdKey, value: installationId);
}
