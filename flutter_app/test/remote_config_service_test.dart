import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:elite_center/data/remote_config_service.dart';

Map<String, dynamic> config({
  String environment = 'staging',
  String apiBaseUrl = 'http://127.0.0.1:8787',
}) => {
  'configVersion': 1,
  'environment': environment,
  'apiBaseUrl': apiBaseUrl,
  'firebase': <String, dynamic>{},
  'google': <String, dynamic>{},
  'features': {
    'studentLogin': true,
    'teacherLogin': true,
    'notifications': true,
  },
  'cachePolicy': {'ttlSeconds': 300, 'maxStaleSeconds': 2592000},
  'maintenanceMode': false,
};

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  group('RemoteConfigService environment isolation', () {
    test('rejects a config for a different build environment', () async {
      final service = RemoteConfigService.forTesting(
        expectedEnvironment: 'staging',
        bootstrapUrl: 'http://127.0.0.1:8787/config.json',
        client: MockClient(
          (_) async =>
              http.Response(jsonEncode(config(environment: 'production')), 200),
        ),
      );

      await expectLater(
        service.initialize(),
        throwsA(isA<RemoteConfigException>()),
      );
    });

    test('accepts a config matching the staging build environment', () async {
      final service = RemoteConfigService.forTesting(
        expectedEnvironment: 'staging',
        bootstrapUrl: 'http://127.0.0.1:8787/config.json',
        client: MockClient(
          (_) async => http.Response(jsonEncode(config()), 200),
        ),
      );

      final result = await service.initialize();

      expect(result.environment, 'staging');
      expect(result.apiBaseUrl, 'http://127.0.0.1:8787');
    });

    test('rejects a production API target in staging config', () async {
      final service = RemoteConfigService.forTesting(
        expectedEnvironment: 'staging',
        bootstrapUrl: 'http://127.0.0.1:8787/config.json',
        client: MockClient(
          (_) async => http.Response(
            jsonEncode(
              config(apiBaseUrl: 'https://elite-center-backend.onrender.com'),
            ),
            200,
          ),
        ),
      );

      await expectLater(
        service.initialize(),
        throwsA(isA<RemoteConfigException>()),
      );
    });

    test('does not use a production cache for the staging build', () async {
      SharedPreferences.setMockInitialValues({
        'elite-center:remote-config:last-good': jsonEncode({
          'savedAt': DateTime.now().millisecondsSinceEpoch,
          'config': config(
            environment: 'production',
            apiBaseUrl: 'https://elite-center-backend.onrender.com',
          ),
        }),
      });
      final service = RemoteConfigService.forTesting(
        expectedEnvironment: 'staging',
        bootstrapUrl: 'http://127.0.0.1:8787/config.json',
        client: MockClient((_) async => http.Response('{}', 503)),
      );

      await expectLater(
        service.initialize(),
        throwsA(isA<RemoteConfigException>()),
      );
    });

    test('keeps using the existing production cache key', () async {
      SharedPreferences.setMockInitialValues({
        'elite-center:remote-config:last-good': jsonEncode({
          'savedAt': DateTime.now().millisecondsSinceEpoch,
          'config': config(
            environment: 'production',
            apiBaseUrl: 'https://elite-center-backend.onrender.com',
          )..['firebase'] = {'projectId': 'existing-production-cache'},
        }),
      });
      final service = RemoteConfigService.forTesting(
        expectedEnvironment: 'production',
        bootstrapUrl: 'https://config.example.test/config.json',
        client: MockClient((_) async => http.Response('{}', 503)),
      );

      final result = await service.initialize();

      expect(result.firebase['projectId'], 'existing-production-cache');
    });

    test('requires an explicit bootstrap URL for staging', () async {
      var requested = false;
      final service = RemoteConfigService.forTesting(
        expectedEnvironment: 'staging',
        client: MockClient((_) async {
          requested = true;
          return http.Response('{}', 200);
        }),
      );

      await expectLater(
        service.initialize(),
        throwsA(isA<RemoteConfigException>()),
      );
      expect(requested, isFalse);
      expect(service.current.environment, 'staging');
      expect(service.current.apiBaseUrl, isEmpty);
    });
  });
}
