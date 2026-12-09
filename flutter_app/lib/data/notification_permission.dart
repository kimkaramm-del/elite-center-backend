import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

import 'firebase_messaging_service.dart';

class NotificationPermission {
  NotificationPermission._();

  static const _channel = MethodChannel('com.elitecenter/notifications');
  static const _askedKey = 'elite-center:notification-permission-asked';
  static const _storage = FlutterSecureStorage();

  static bool isAuthorized(AuthorizationStatus status) =>
      status == AuthorizationStatus.authorized ||
      status == AuthorizationStatus.provisional;

  static Future<bool> isEnabled() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return false;
    if (FirebaseMessagingService.isInitialized) {
      final settings = await FirebaseMessaging.instance
          .getNotificationSettings();
      return isAuthorized(settings.authorizationStatus);
    }

    final enabled = await _channel.invokeMethod<bool>('hasPermission');
    if (enabled == null) {
      throw PlatformException(
        code: 'invalid_permission_status',
        message: 'تعذر التحقق من حالة أذونات الإشعارات.',
      );
    }
    return enabled;
  }

  static Future<void> requestOnce() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    if (FirebaseMessagingService.isInitialized) {
      if (await _storage.read(key: _askedKey) == 'true') {
        await FirebaseMessagingService.refreshTokenIfAuthorized();
        return;
      }
      await FirebaseMessagingService.requestPermission();
      await _storage.write(key: _askedKey, value: 'true');
      return;
    }

    if (await _storage.read(key: _askedKey) == 'true') return;
    await _channel.invokeMethod<bool>('requestPermission');
    await _storage.write(key: _askedKey, value: 'true');
  }

  static Future<void> openAppNotificationSettings() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    await _channel.invokeMethod<void>('openNotificationSettings');
  }

  static Future<void> showLocalNotification({
    required String title,
    required String body,
  }) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    await _channel.invokeMethod<void>('showNotification', {
      'title': title,
      'body': body,
    });
  }
}
