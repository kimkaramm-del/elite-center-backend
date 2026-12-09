import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

typedef JsonMap = Map<String, dynamic>;

class RemoteConfigException implements Exception {
  const RemoteConfigException(this.message);

  final String message;
}

class RemoteAppConfig {
  const RemoteAppConfig({
    required this.configVersion,
    required this.environment,
    required this.apiBaseUrl,
    required this.firebase,
    required this.google,
    required this.features,
    required this.cachePolicy,
    required this.maintenanceMode,
  });

  final int configVersion;
  final String environment;
  final String apiBaseUrl;
  final JsonMap firebase;
  final JsonMap google;
  final JsonMap features;
  final JsonMap cachePolicy;
  final bool maintenanceMode;
}

class RemoteConfigService {
  RemoteConfigService._({
    required String expectedEnvironment,
    required String bootstrapUrl,
    http.Client? client,
  }) : _expectedEnvironment = expectedEnvironment,
       _bootstrapUrl = bootstrapUrl,
       _client = client ?? http.Client();

  static const _productionEnvironment = 'production';
  static const _stagingEnvironment = 'staging';
  static const _productionApiHost = 'elite-center-backend.onrender.com';
  static const _productionApiBaseUrl =
      'https://elite-center-backend.onrender.com';
  static const _productionBootstrapUrl =
      'https://elite-center-backend.onrender.com/config.json';
  static const _buildEnvironment = String.fromEnvironment(
    'APP_ENV',
    defaultValue: _productionEnvironment,
  );
  static const _configuredBootstrapUrl = String.fromEnvironment(
    'REMOTE_CONFIG_URL',
  );
  static final _resolvedBootstrapUrl = _configuredBootstrapUrl != ''
      ? _configuredBootstrapUrl
      : _buildEnvironment == _productionEnvironment
      ? _productionBootstrapUrl
      : '';
  static final RemoteConfigService instance = RemoteConfigService._(
    expectedEnvironment: _buildEnvironment,
    bootstrapUrl: _resolvedBootstrapUrl,
  );

  @visibleForTesting
  factory RemoteConfigService.forTesting({
    required String expectedEnvironment,
    String? bootstrapUrl,
    http.Client? client,
  }) => RemoteConfigService._(
    expectedEnvironment: expectedEnvironment,
    bootstrapUrl: bootstrapUrl ?? '',
    client: client,
  );

  static const _requestTimeout = Duration(seconds: 8);
  static const _minimumSupportedConfigVersion = 1;
  static const _cacheKeyPrefix = 'elite-center:remote-config:last-good';

  final String _expectedEnvironment;
  final String _bootstrapUrl;
  final http.Client _client;
  RemoteAppConfig? _current;
  String get _cacheKey => _expectedEnvironment == _productionEnvironment
      ? _cacheKeyPrefix
      : '$_cacheKeyPrefix:$_expectedEnvironment';
  RemoteAppConfig get current => _current ?? _fallback;

  RemoteAppConfig get _fallback => RemoteAppConfig(
    configVersion: 1,
    environment: _expectedEnvironment,
    apiBaseUrl: _expectedEnvironment == _productionEnvironment
        ? _productionApiBaseUrl
        : '',
    firebase: const <String, dynamic>{},
    google: const <String, dynamic>{},
    features: const <String, dynamic>{
      'studentLogin': true,
      'teacherLogin': true,
      'notifications': true,
    },
    cachePolicy: const <String, dynamic>{
      'ttlSeconds': 300,
      'maxStaleSeconds': 2592000,
    },
    maintenanceMode: false,
  );

  Future<RemoteAppConfig> initialize({bool forceRefresh = false}) async {
    _validateBuildTarget();
    final bootstrapUri = _validatedBootstrapUri();
    final cached = await _readCache();
    if (cached != null) _current = cached;
    if (!forceRefresh && cached != null) {
      final age = DateTime.now().difference(
        DateTime.fromMillisecondsSinceEpoch(await _readCacheSavedAt()),
      );
      final ttl = Duration(
        seconds: (cached.cachePolicy['ttlSeconds'] as num? ?? 300).toInt(),
      );
      if (age <= ttl) return cached;
    }

    try {
      final response = await _client
          .get(bootstrapUri, headers: const {'accept': 'application/json'})
          .timeout(_requestTimeout);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw RemoteConfigException(
          'Remote configuration returned HTTP ${response.statusCode}.',
        );
      }
      final decoded = jsonDecode(response.body);
      if (decoded is! Map<String, dynamic>) {
        throw const RemoteConfigException(
          'Remote configuration root must be a JSON object.',
        );
      }
      final parsed = _parseAndValidate(decoded);
      await _writeCache(parsed);
      _current = parsed;
      return parsed;
    } on TimeoutException {
      return _cachedOrFallback(cached, 'Remote config request timed out.');
    } on http.ClientException catch (error) {
      debugPrint('Remote config fetch failed: $error');
      return _cachedOrFallback(cached, 'Remote config request failed.');
    } on FormatException catch (error) {
      debugPrint('Remote config JSON is malformed: $error');
      return _cachedOrFallback(cached, 'Remote config JSON is malformed.');
    } on PlatformException catch (error) {
      debugPrint('Remote config cache is unavailable: $error');
    } on RemoteConfigException catch (error) {
      debugPrint('Remote config rejected: ${error.message}');
    }
    return _cachedOrFallback(cached, 'Remote config is unavailable.');
  }

  RemoteAppConfig _parseAndValidate(JsonMap json) {
    final version = json['configVersion'];
    if (version is! int || version < _minimumSupportedConfigVersion) {
      throw const RemoteConfigException(
        'Unsupported remote configuration version.',
      );
    }
    final environment = json['environment'];
    if (environment != _expectedEnvironment) {
      throw RemoteConfigException(
        'Remote configuration environment does not match '
        '$_expectedEnvironment.',
      );
    }
    final apiBaseUrl = json['apiBaseUrl'];
    if (apiBaseUrl is! String) {
      throw const RemoteConfigException('apiBaseUrl is missing.');
    }
    final uri = Uri.tryParse(apiBaseUrl);
    if (uri == null ||
        !uri.hasScheme ||
        !uri.hasAuthority ||
        !['http', 'https'].contains(uri.scheme) ||
        uri.userInfo.isNotEmpty) {
      throw const RemoteConfigException('apiBaseUrl is invalid.');
    }
    final isLoopback = _isLoopback(uri.host);
    if (uri.scheme != 'https' && !(uri.scheme == 'http' && isLoopback)) {
      throw const RemoteConfigException(
        'Non-loopback apiBaseUrl must use HTTPS.',
      );
    }
    if (environment == _productionEnvironment && uri.scheme != 'https') {
      throw const RemoteConfigException(
        'Production apiBaseUrl must use HTTPS.',
      );
    }
    if (environment != _productionEnvironment &&
        uri.host == _productionApiHost) {
      throw const RemoteConfigException(
        'A non-production config cannot target the production API.',
      );
    }
    final firebase = json['firebase'];
    final google = json['google'];
    final features = json['features'];
    final cachePolicy = json['cachePolicy'];
    if (firebase is! Map ||
        google is! Map ||
        features is! Map ||
        cachePolicy is! Map) {
      throw const RemoteConfigException(
        'Required configuration objects are missing.',
      );
    }
    final ttl = cachePolicy['ttlSeconds'];
    final maxStale = cachePolicy['maxStaleSeconds'];
    if (ttl is! int || ttl < 30 || maxStale is! int || maxStale < 300) {
      throw const RemoteConfigException('Cache policy is invalid.');
    }
    if (json['maintenanceMode'] is! bool) {
      throw const RemoteConfigException('maintenanceMode is invalid.');
    }

    return RemoteAppConfig(
      configVersion: version,
      environment: environment as String,
      apiBaseUrl: apiBaseUrl,
      firebase: Map<String, dynamic>.from(firebase),
      google: Map<String, dynamic>.from(google),
      features: Map<String, dynamic>.from(features),
      cachePolicy: Map<String, dynamic>.from(cachePolicy),
      maintenanceMode: json['maintenanceMode'] as bool,
    );
  }

  Future<RemoteAppConfig?> _readCache() async {
    try {
      final preferences = await SharedPreferences.getInstance();
      final raw = preferences.getString(_cacheKey);
      if (raw == null) return null;
      final decoded = jsonDecode(raw);
      if (decoded is Map &&
          decoded['savedAt'] is int &&
          decoded['config'] is Map) {
        return _parseAndValidate(
          Map<String, dynamic>.from(decoded['config'] as Map),
        );
      }
    } on FormatException catch (error) {
      debugPrint('Discarding malformed cached remote config: $error');
    } on RemoteConfigException catch (error) {
      debugPrint(
        'Discarding incompatible cached remote config: ${error.message}',
      );
    } on TypeError catch (error) {
      debugPrint('Discarding invalid cached remote config: $error');
    } on PlatformException catch (error) {
      debugPrint('Unable to read remote config cache: $error');
    }
    return null;
  }

  Future<int> _readCacheSavedAt() async {
    try {
      final raw = (await SharedPreferences.getInstance()).getString(_cacheKey);
      final decoded = raw == null ? null : jsonDecode(raw);
      if (decoded is Map && decoded['savedAt'] is int) {
        return decoded['savedAt'] as int;
      }
    } on FormatException catch (error) {
      debugPrint('Unable to read remote config cache age: $error');
    } on PlatformException catch (error) {
      debugPrint('Unable to read remote config cache age: $error');
    }
    return 0;
  }

  Future<void> _writeCache(RemoteAppConfig config) async {
    final raw = jsonEncode({
      'savedAt': DateTime.now().millisecondsSinceEpoch,
      'config': {
        'configVersion': config.configVersion,
        'environment': config.environment,
        'apiBaseUrl': config.apiBaseUrl,
        'firebase': config.firebase,
        'google': config.google,
        'features': config.features,
        'cachePolicy': config.cachePolicy,
        'maintenanceMode': config.maintenanceMode,
      },
    });
    try {
      await (await SharedPreferences.getInstance()).setString(_cacheKey, raw);
    } on PlatformException catch (error) {
      debugPrint('Unable to persist remote config: $error');
    }
  }

  void _validateBuildTarget() {
    if (![
      _productionEnvironment,
      _stagingEnvironment,
      'development',
    ].contains(_expectedEnvironment)) {
      throw RemoteConfigException(
        'Unsupported app environment: $_expectedEnvironment.',
      );
    }
  }

  Uri _validatedBootstrapUri() {
    if (_bootstrapUrl.isEmpty) {
      throw RemoteConfigException(
        'REMOTE_CONFIG_URL is required for $_expectedEnvironment.',
      );
    }

    final uri = Uri.tryParse(_bootstrapUrl);
    if (uri == null ||
        !uri.hasScheme ||
        !uri.hasAuthority ||
        !['http', 'https'].contains(uri.scheme) ||
        uri.userInfo.isNotEmpty) {
      throw const RemoteConfigException('REMOTE_CONFIG_URL is invalid.');
    }
    if (uri.scheme != 'https' &&
        !(uri.scheme == 'http' && _isLoopback(uri.host))) {
      throw const RemoteConfigException(
        'Non-loopback REMOTE_CONFIG_URL must use HTTPS.',
      );
    }
    if (_expectedEnvironment != _productionEnvironment &&
        uri.host == _productionApiHost) {
      throw const RemoteConfigException(
        'A non-production build cannot fetch production config.',
      );
    }
    return uri;
  }

  bool _isLoopback(String host) =>
      ['localhost', '127.0.0.1', '::1'].contains(host);

  RemoteAppConfig _cachedOrFallback(RemoteAppConfig? cached, String message) {
    if (cached != null) return cached;
    if (_expectedEnvironment == _productionEnvironment) return _fallback;
    throw RemoteConfigException(message);
  }
}
