import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart'
    show Firebase, FirebaseException;
import 'package:flutter/services.dart';
import 'package:google_sign_in/google_sign_in.dart';

import '../firebase_options.dart';
import 'firebase_service.dart';

class GoogleAuthCancelledException implements Exception {
  const GoogleAuthCancelledException();
}

class GoogleAuthService {
  GoogleAuthService._();

  static Future<void>? _googleInitialization;
  static Future<String>? _signInInFlight;

  static Future<String> signInAndGetIdToken() async {
    final existing = _signInInFlight;
    if (existing != null) return existing;
    final operation = _signInAndGetIdToken();
    _signInInFlight = operation;
    try {
      return await operation;
    } finally {
      if (identical(_signInInFlight, operation)) _signInInFlight = null;
    }
  }

  static Future<String> _signInAndGetIdToken() async {
    try {
      if (!EliteFirebaseOptions.isConfigured ||
          !EliteFirebaseOptions.isGoogleSignInConfigured) {
        throw StateError(
          'إعداد Firebase وتسجيل الدخول بحساب Google غير مكتمل.',
        );
      }

      await FirebaseService.initialize();
      await _initializeGoogleSignIn();
      final googleUser = await GoogleSignIn.instance.authenticate();
      final idToken = googleUser.authentication.idToken;
      if (idToken == null || idToken.isEmpty) {
        throw StateError('تعذر الحصول على رمز Google. تحقق من إعداد OAuth.');
      }

      final credential = GoogleAuthProvider.credential(idToken: idToken);
      final userCredential = await FirebaseAuth.instance.signInWithCredential(
        credential,
      );
      final firebaseToken = await userCredential.user?.getIdToken(true);
      if (firebaseToken == null || firebaseToken.isEmpty) {
        throw StateError('تعذر التحقق من حساب Google.');
      }
      return firebaseToken;
    } on GoogleSignInException catch (error) {
      switch (error.code) {
        case GoogleSignInExceptionCode.canceled:
          throw const GoogleAuthCancelledException();
        case GoogleSignInExceptionCode.interrupted:
          throw StateError('تمت مقاطعة تسجيل الدخول. حاول مجدداً.');
        case GoogleSignInExceptionCode.clientConfigurationError:
        case GoogleSignInExceptionCode.providerConfigurationError:
          throw StateError(
            'إعداد Google OAuth غير صحيح. تواصل مع إدارة المركز.',
          );
        case GoogleSignInExceptionCode.uiUnavailable:
          throw StateError(
            'تعذر فتح نافذة Google الآن. تأكد من اتصالك وحاول مجدداً.',
          );
        case GoogleSignInExceptionCode.userMismatch:
          await GoogleSignIn.instance.signOut();
          throw StateError('اخرج من حساب Google السابق ثم أعد المحاولة.');
        case GoogleSignInExceptionCode.unknownError:
          throw StateError('تعذر إكمال تسجيل الدخول بحساب Google.');
      }
    } on FirebaseAuthException catch (error) {
      if (error.code == 'network-request-failed') {
        throw StateError('تحقق من اتصال الإنترنت ثم حاول مجدداً.');
      }
      throw StateError('رفض Firebase بيانات الاعتماد. سجّل الدخول مجدداً.');
    } on PlatformException catch (error) {
      if (error.code.contains('network') || error.code.contains('INTERNET')) {
        throw StateError('تحقق من اتصال الإنترنت ثم حاول مجدداً.');
      }
      throw StateError('تعذر إكمال تسجيل الدخول بحساب Google.');
    } on FirebaseException catch (_) {
      throw StateError('تعذر التحقق من جلسة Firebase.');
    }
  }

  static Future<void> _initializeGoogleSignIn() async {
    final initialization = _googleInitialization ??= GoogleSignIn.instance
        .initialize(serverClientId: EliteFirebaseOptions.googleServerClientId);
    try {
      await initialization;
    } catch (_) {
      _googleInitialization = null;
      rethrow;
    }
  }

  static Future<String> refreshIdToken() async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) return signInAndGetIdToken();
    final token = await user.getIdToken(true);
    if (token == null || token.isEmpty) {
      throw StateError('تعذر تحديث جلسة Google.');
    }
    return token;
  }

  static Future<void> signOut() async {
    if (Firebase.apps.isNotEmpty) {
      await FirebaseAuth.instance.signOut();
    }
    if (_googleInitialization != null) {
      await GoogleSignIn.instance.signOut();
    }
  }
}
