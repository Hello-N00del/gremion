//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

import 'dart:async';

import 'package:built_value/json_object.dart';
import 'package:built_value/serializer.dart';
import 'package:dio/dio.dart';

import 'package:gremion_kernel_core_client/src/api_util.dart';
import 'package:gremion_kernel_core_client/src/model/authz_decision.dart';
import 'package:gremion_kernel_core_client/src/model/authz_decision_request.dart';
import 'package:gremion_kernel_core_client/src/model/grant.dart';
import 'package:gremion_kernel_core_client/src/model/grant_issue_request.dart';
import 'package:gremion_kernel_core_client/src/model/grant_list.dart';
import 'package:gremion_kernel_core_client/src/model/problem.dart';
import 'package:gremion_kernel_core_client/src/model/revoke_all_result.dart';
import 'package:gremion_kernel_core_client/src/model/role.dart';
import 'package:gremion_kernel_core_client/src/model/role_create_request.dart';
import 'package:gremion_kernel_core_client/src/model/role_update_request.dart';

class AuthzApi {

  final Dio _dio;

  final Serializers _serializers;

  const AuthzApi(this._dio, this._serializers);

  /// Create a customer-defined role: a bundle of catalogue rights owned by one committee, or customer-wide (usermgmt U4)
  /// 
  ///
  /// Parameters:
  /// * [roleCreateRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Role] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Role>> createRole({ 
    required RoleCreateRequest roleCreateRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/roles';
    final _options = Options(
      method: r'POST',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      contentType: 'application/json',
      validateStatus: validateStatus,
    );

    dynamic _bodyData;

    try {
      const _type = FullType(RoleCreateRequest);
      _bodyData = _serializers.serialize(roleCreateRequest, specifiedType: _type);

    } catch(error, stackTrace) {
      throw DioException(
         requestOptions: _options.compose(
          _dio.options,
          _path,
        ),
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    final _response = await _dio.request<Object>(
      _path,
      data: _bodyData,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    Role? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Role),
      ) as Role;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Role>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// May this person do this in this body? The one decision point (module callers only)
  /// 
  ///
  /// Parameters:
  /// * [authzDecisionRequest] 
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [AuthzDecision] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<AuthzDecision>> decideAuthz({ 
    required AuthzDecisionRequest authzDecisionRequest,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/authz/decisions';
    final _options = Options(
      method: r'POST',
      headers: <String, dynamic>{
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'apiKey',
            'name': 'moduleCaller',
            'keyName': 'x-internal-auth',
            'where': 'header',
          },
        ],
        ...?extra,
      },
      contentType: 'application/json',
      validateStatus: validateStatus,
    );

    dynamic _bodyData;

    try {
      const _type = FullType(AuthzDecisionRequest);
      _bodyData = _serializers.serialize(authzDecisionRequest, specifiedType: _type);

    } catch(error, stackTrace) {
      throw DioException(
         requestOptions: _options.compose(
          _dio.options,
          _path,
        ),
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    final _response = await _dio.request<Object>(
      _path,
      data: _bodyData,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    AuthzDecision? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(AuthzDecision),
      ) as AuthzDecision;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<AuthzDecision>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// Issue a grant (a customer administrator inside their own tenant; TRD-091, TRD-090)
  /// 
  ///
  /// Parameters:
  /// * [grantIssueRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Grant] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Grant>> issueAuthzGrant({ 
    required GrantIssueRequest grantIssueRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/authz/grants';
    final _options = Options(
      method: r'POST',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      contentType: 'application/json',
      validateStatus: validateStatus,
    );

    dynamic _bodyData;

    try {
      const _type = FullType(GrantIssueRequest);
      _bodyData = _serializers.serialize(grantIssueRequest, specifiedType: _type);

    } catch(error, stackTrace) {
      throw DioException(
         requestOptions: _options.compose(
          _dio.options,
          _path,
        ),
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    final _response = await _dio.request<Object>(
      _path,
      data: _bodyData,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    Grant? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Grant),
      ) as Grant;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Grant>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// The grants of one body of the resolved customer
  /// 
  ///
  /// Parameters:
  /// * [bodyId] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [personId] 
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [GrantList] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<GrantList>> listAuthzGrants({ 
    required String bodyId,
    String? xForwardedHost,
    String? xProxyTrust,
    String? personId,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/authz/grants';
    final _options = Options(
      method: r'GET',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      validateStatus: validateStatus,
    );

    final _queryParameters = <String, dynamic>{
      r'bodyId': encodeQueryParameter(_serializers, bodyId, const FullType(String)),
      if (personId != null) r'personId': encodeQueryParameter(_serializers, personId, const FullType(String)),
    };

    final _response = await _dio.request<Object>(
      _path,
      options: _options,
      queryParameters: _queryParameters,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    GrantList? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(GrantList),
      ) as GrantList;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<GrantList>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// Retire a customer-defined role: it counts nothing from the next request on, its grants are kept for the history; refused (409 role_in_use) while a seat confers it or a group names it
  /// 
  ///
  /// Parameters:
  /// * [roleKey] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Role] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Role>> retireRole({ 
    required String roleKey,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/roles/{roleKey}/retire'.replaceAll('{' r'roleKey' '}', encodeQueryParameter(_serializers, roleKey, const FullType(String)).toString());
    final _options = Options(
      method: r'POST',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      validateStatus: validateStatus,
    );

    final _response = await _dio.request<Object>(
      _path,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    Role? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Role),
      ) as Role;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Role>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// Revoke every directly issued open grant of one person in one step-up window (PRD-IDN-002); rights that come from a membership or an office end with that membership or office, or when the person is disabled
  /// 
  ///
  /// Parameters:
  /// * [personId] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [RevokeAllResult] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<RevokeAllResult>> revokeAllAuthzGrants({ 
    required String personId,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/authz/persons/{personId}/revoke-all'.replaceAll('{' r'personId' '}', encodeQueryParameter(_serializers, personId, const FullType(String)).toString());
    final _options = Options(
      method: r'POST',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      validateStatus: validateStatus,
    );

    final _response = await _dio.request<Object>(
      _path,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    RevokeAllResult? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(RevokeAllResult),
      ) as RevokeAllResult;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<RevokeAllResult>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// Revoke one open grant
  /// 
  ///
  /// Parameters:
  /// * [grantId] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Grant] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Grant>> revokeAuthzGrant({ 
    required String grantId,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/authz/grants/{grantId}/revoke'.replaceAll('{' r'grantId' '}', encodeQueryParameter(_serializers, grantId, const FullType(String)).toString());
    final _options = Options(
      method: r'POST',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      validateStatus: validateStatus,
    );

    final _response = await _dio.request<Object>(
      _path,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    Grant? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Grant),
      ) as Grant;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Grant>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

  /// Change the labels or the rights of a customer-defined role; its owner and scope never change, the built-in roles are immutable
  /// 
  ///
  /// Parameters:
  /// * [roleKey] 
  /// * [roleUpdateRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Role] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Role>> updateRole({ 
    required String roleKey,
    required RoleUpdateRequest roleUpdateRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/roles/{roleKey}'.replaceAll('{' r'roleKey' '}', encodeQueryParameter(_serializers, roleKey, const FullType(String)).toString());
    final _options = Options(
      method: r'PATCH',
      headers: <String, dynamic>{
        if (xForwardedHost != null) r'x-forwarded-host': xForwardedHost,
        if (xProxyTrust != null) r'x-proxy-trust': xProxyTrust,
        ...?headers,
      },
      extra: <String, dynamic>{
        'secure': <Map<String, String>>[
          {
            'type': 'http',
            'scheme': 'bearer',
            'name': 'bearer',
          },
        ],
        ...?extra,
      },
      contentType: 'application/json',
      validateStatus: validateStatus,
    );

    dynamic _bodyData;

    try {
      const _type = FullType(RoleUpdateRequest);
      _bodyData = _serializers.serialize(roleUpdateRequest, specifiedType: _type);

    } catch(error, stackTrace) {
      throw DioException(
         requestOptions: _options.compose(
          _dio.options,
          _path,
        ),
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    final _response = await _dio.request<Object>(
      _path,
      data: _bodyData,
      options: _options,
      cancelToken: cancelToken,
      onSendProgress: onSendProgress,
      onReceiveProgress: onReceiveProgress,
    );

    Role? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Role),
      ) as Role;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Role>(
      data: _responseData,
      headers: _response.headers,
      isRedirect: _response.isRedirect,
      requestOptions: _response.requestOptions,
      redirects: _response.redirects,
      statusCode: _response.statusCode,
      statusMessage: _response.statusMessage,
      extra: _response.extra,
    );
  }

}
