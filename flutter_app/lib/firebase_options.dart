import 'package:firebase_core/firebase_core.dart';
import 'data/remote_config_service.dart';

class EliteFirebaseOptions {
  EliteFirebaseOptions._();

  static const dartApiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const dartAppId = String.fromEnvironment('FIREBASE_APP_ID');
  static const dartMessagingSenderId = String.fromEnvironment(
    'FIREBASE_MESSAGING_SENDER_ID',
  );
  static const dartProjectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
  static const dartGoogleServerClientId = String.fromEnvironment(
    'GOOGLE_SERVER_CLIENT_ID',
  );

  static String get apiKey =>
      _remoteString('apiKey') ?? dartApiKey;
  static String get appId =>
      _remoteString('appId') ?? dartAppId;
  static String get messagingSenderId =>
      _remoteString('messagingSenderId') ?? dartMessagingSenderId;
  static String get projectId =>
      _remoteString('projectId') ?? dartProjectId;
  static String get googleServerClientId =>
      RemoteConfigService.instance.current.google['serverClientId'] as String? ??
      dartGoogleServerClientId;

  static String? _remoteString(String field) {
    final value =
        RemoteConfigService.instance.current.firebase[field];
    return value is String && value.isNotEmpty ? value : null;
  }

  static bool _hasValue(String value) =>
      value.isNotEmpty && !value.startsWith('replace-with-');

  static bool get isConfigured =>
      _hasValue(apiKey) &&
      _hasValue(appId) &&
      _hasValue(messagingSenderId) &&
      _hasValue(projectId);

  static bool get isGoogleSignInConfigured =>
      _hasValue(googleServerClientId) &&
      googleServerClientId.endsWith('.apps.googleusercontent.com');

  static FirebaseOptions get android => FirebaseOptions(
    apiKey: apiKey,
    appId: appId,
    messagingSenderId: messagingSenderId,
    projectId: projectId,
  );
}
