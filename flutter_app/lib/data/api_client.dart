import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

import 'api_cache.dart';
import 'remote_config_service.dart';

typedef JsonMap = Map<String, dynamic>;

class ApiException implements Exception {
  const ApiException(this.message, {this.statusCode});

  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

String buildApiRequestDedupeKey(String method, Uri uri, String? sessionToken) =>
    '$method:${uri.toString()}:${sessionToken ?? 'public'}';

class EliteApi {
  EliteApi._();

  static final EliteApi instance = EliteApi._();
  static const _tokenKey = 'elite-center:student-session';
  static String get _apiBase => RemoteConfigService.instance.current.apiBaseUrl;
  static const _requestTimeout = Duration(seconds: 12);
  static const _secureStorage = FlutterSecureStorage();

  final http.Client _client = http.Client();
  final Map<String, Future<JsonMap>> _inFlightRequests =
      <String, Future<JsonMap>>{};
  String? _token;

  bool get hasSession => _token != null;

  Future<JsonMap?> restoreSession() async {
    _token = await _secureStorage.read(key: _tokenKey);
    if (_token == null) return null;
    try {
      return await request('/api/session');
    } on ApiException catch (error) {
      if (error.statusCode == 401 || error.statusCode == 403) {
        await clearSession();
        return null;
      }
      rethrow;
    }
  }

  Future<JsonMap> request(
    String path, {
    String method = 'GET',
    Object? body,
    bool authenticated = true,
    bool cacheable = false,
    bool forceRefresh = false,
  }) async {
    final uri = Uri.parse('$_apiBase$path');
    final dedupeKey = buildApiRequestDedupeKey(
      method,
      uri,
      authenticated ? _token : null,
    );
    if (method == 'GET' && !forceRefresh) {
      final existing = _inFlightRequests[dedupeKey];
      if (existing != null) return existing;
    }

    final cacheKey = cacheable
        ? buildApiCacheKey(
            path,
            environment: RemoteConfigService.instance.current.environment,
            sessionToken: authenticated ? _token : null,
          )
        : null;
    final cached =
        cacheable ? await ApiCache.instance.read(path, cacheKey: cacheKey) : null;
    if (!forceRefresh && cached?.isFresh == true) return cached!.payload;

    final headers = <String, String>{
      'accept': 'application/json',
      'origin': 'https://localhost',
    };
    if (body != null) headers['content-type'] = 'application/json';
    if (authenticated && _token != null) {
      headers['authorization'] = 'Bearer $_token';
    }

    late http.Response response;
    Future<JsonMap> operation;
    operation = () async {
      try {
        response = await _client
            .send(
              http.Request(method, uri)
                ..headers.addAll(headers)
                ..body = body == null ? '' : jsonEncode(body),
            )
            .then(http.Response.fromStream)
            .timeout(_requestTimeout);
      } on TimeoutException {
        if (cached?.isUsableOffline == true) return cached!.payload;
        throw const ApiException(
          'انتهت مهلة الاتصال. تحقق من الإنترنت وحاول مجدداً.',
        );
      } on http.ClientException {
        if (cached?.isUsableOffline == true) return cached!.payload;
        throw const ApiException(
          'تعذر الاتصال بخادم مركز النخبة. تحقق من عنوان الخادم واتصال الإنترنت.',
        );
      } on FormatException {
        throw const ApiException('عنوان خادم API غير صالح.');
      }

      JsonMap payload;
      try {
        final decoded = jsonDecode(response.body);
        payload = decoded is Map<String, dynamic>
            ? decoded
            : <String, dynamic>{};
      } on FormatException {
        throw const ApiException('استجاب الخادم ببيانات غير مفهومة.');
      }

      if (response.statusCode == 401 || response.statusCode == 403) {
        if (authenticated) await clearSession();
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        if (response.statusCode == 429) {
          throw const ApiException(
            'طلبات كثيرة جداً. انتظر قليلاً ثم حاول مجدداً.',
            statusCode: 429,
          );
        }
        if (response.statusCode == 503) {
          throw const ApiException(
            'الخدمة غير متاحة مؤقتاً. حاول مجدداً لاحقاً.',
            statusCode: 503,
          );
        }
        if (response.statusCode >= 500 && cached?.isUsableOffline == true) {
          return cached!.payload;
        }
        throw ApiException(
          payload['error'] as String? ??
              'تعذر إكمال الطلب (${response.statusCode}).',
          statusCode: response.statusCode,
        );
      }
      if (cacheable) {
        await ApiCache.instance.write(path, payload, cacheKey: cacheKey);
      }
      return payload;
    }();

    if (method == 'GET') _inFlightRequests[dedupeKey] = operation;
    try {
      return await operation;
    } finally {
      if (method == 'GET') _inFlightRequests.remove(dedupeKey);
    }
  }

  Future<JsonMap> signInWithGoogle({
    required String idToken,
    required String role,
    String instituteCode = '',
  }) async {
    final result = await request(
      '/api/auth/google/$role',
      method: 'POST',
      authenticated: false,
      body: {
        'idToken': idToken,
        if (role == 'student' && instituteCode.trim().isNotEmpty)
          'instituteCode': instituteCode.trim(),
      },
    );
    if (result['needsRegistration'] == true ||
        result['needsInstituteCode'] == true ||
        result['pendingApproval'] == true) {
      return result;
    }

    final token = result['sessionToken'];
    if (token is! String || token.isEmpty) {
      throw const ApiException('لم يُنشئ الخادم جلسة آمنة لهذا الحساب.');
    }
    await _secureStorage.write(key: _tokenKey, value: token);
    _token = token;
    return request('/api/session');
  }

  Future<void> clearSession() async {
    _token = null;
    try {
      await _secureStorage.delete(key: _tokenKey);
      await ApiCache.instance.clear();
    } on Exception {
      // The in-memory session is cleared even if secure storage is unavailable.
    }
  }

  Future<void> logout({String? firebaseInstallationId}) async {
    try {
      await request(
        '/api/logout',
        method: 'POST',
        body: firebaseInstallationId == null
            ? null
            : {'firebaseInstallationId': firebaseInstallationId},
      );
    } finally {
      await clearSession();
    }
  }

  Future<JsonMap> catalog({bool forceRefresh = false}) => request(
    '/api/catalog',
    authenticated: false,
    cacheable: true,
    forceRefresh: forceRefresh,
  );

  Future<JsonMap> news({bool forceRefresh = false}) => request(
    '/api/news',
    authenticated: false,
    cacheable: true,
    forceRefresh: forceRefresh,
  );

  Future<JsonMap> registrationRequest(JsonMap values) => request(
    '/api/requests',
    method: 'POST',
    authenticated: false,
    body: values,
  );

  Future<JsonMap> profile() => request('/api/profile');

  Future<JsonMap> updateTeacherLearningContent({
    List<JsonMap>? studyTips,
    List<JsonMap>? schedule,
  }) => request(
    '/api/teacher/learning-content',
    method: 'PUT',
    body: {'studyTips': ?studyTips, 'schedule': ?schedule},
  );

  Future<JsonMap> myRequests() => request('/api/my-requests');

  Future<JsonMap> marks() => request('/api/marks');

  Future<JsonMap> rewards({required String month}) =>
      request('/api/rewards?month=${Uri.encodeQueryComponent(month)}');

  Future<JsonMap> submitHomework({
    required String assignmentId,
    required String text,
  }) => request(
    '/api/rewards/homework',
    method: 'POST',
    body: {'assignmentId': assignmentId, 'text': text},
  );

  Future<JsonMap> objectToRewardStatement({
    required String month,
    required String reason,
  }) => request(
    '/api/rewards/objection',
    method: 'POST',
    body: {'month': month, 'reason': reason},
  );

  Future<JsonMap> announcements() => request('/api/announcements');

  Future<JsonMap> communityPosts({int cursor = 0, String query = ''}) {
    final parameters = <String, String>{'cursor': '$cursor'};
    if (query.trim().isNotEmpty) parameters['q'] = query.trim();
    return request(
      '/api/community/posts?${Uri(queryParameters: parameters).query}',
    );
  }

  Future<JsonMap> myCommunityPosts() => request('/api/community/mine');

  Future<JsonMap> createPost(String text) =>
      request('/api/community/posts', method: 'POST', body: {'text': text});

  Future<JsonMap> reactToPost(String id) =>
      request('/api/community/posts/$id/reaction', method: 'POST');

  Future<JsonMap> bookmarkPost(String id) =>
      request('/api/community/posts/$id/bookmark', method: 'POST');

  Future<JsonMap> deletePost(String id) =>
      request('/api/community/posts/$id', method: 'DELETE');

  Future<JsonMap> reportPost(String id, String reason) => request(
    '/api/community/posts/$id/report',
    method: 'POST',
    body: {'reason': reason},
  );

  Future<JsonMap> addComment(String id, String text) => request(
    '/api/community/posts/$id/comments',
    method: 'POST',
    body: {'text': text},
  );

  Future<JsonMap> markNotificationRead(String id) =>
      request('/api/notifications/$id/read', method: 'POST');

  Future<JsonMap> markNotificationSectionRead(String type) => request(
    '/api/notifications/read-section',
    method: 'POST',
    body: {'type': type},
  );

  Future<JsonMap> notifications() => request('/api/notifications');

  Future<JsonMap> registerNotificationDevice(String firebaseInstallationId) =>
      request(
        '/api/notifications/device',
        method: 'POST',
        body: {'firebaseInstallationId': firebaseInstallationId},
      );

  void close() => _client.close();
}

JsonMap asJsonMap(Object? value) =>
    value is Map<String, dynamic> ? value : <String, dynamic>{};

List<JsonMap> asJsonList(Object? value) => value is List
    ? value.whereType<Map<String, dynamic>>().toList()
    : <JsonMap>[];
