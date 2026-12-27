//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

import 'dart:async';

import 'package:built_value/json_object.dart';
import 'package:built_value/serializer.dart';
import 'package:dio/dio.dart';

import 'package:gremion_kernel_core_client/src/api_util.dart';
import 'package:gremion_kernel_core_client/src/model/correct_membership_request.dart';
import 'package:gremion_kernel_core_client/src/model/create_org_unit_request.dart';
import 'package:gremion_kernel_core_client/src/model/create_seat_request.dart';
import 'package:gremion_kernel_core_client/src/model/end_membership_request.dart';
import 'package:gremion_kernel_core_client/src/model/end_tenure_request.dart';
import 'package:gremion_kernel_core_client/src/model/end_tenures_bulk_request.dart';
import 'package:gremion_kernel_core_client/src/model/ensure_person_request.dart';
import 'package:gremion_kernel_core_client/src/model/ensured_person.dart';
import 'package:gremion_kernel_core_client/src/model/problem.dart';
import 'package:gremion_kernel_core_client/src/model/seat_written.dart';
import 'package:gremion_kernel_core_client/src/model/start_tenure_request.dart';
import 'package:gremion_kernel_core_client/src/model/tenures_ended.dart';
import 'package:gremion_kernel_core_client/src/model/update_org_unit_request.dart';
import 'package:gremion_kernel_core_client/src/model/update_seat_request.dart';
import 'package:gremion_kernel_core_client/src/model/written.dart';

class RosterApi {

  final Dio _dio;

  final Serializers _serializers;

  const RosterApi(this._dio, this._serializers);

  /// Corrects a membership: the vote, the dates
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. Only the columns that change are written. Conferring the vote names its basis (basis_required) and writes the roster_change ledger; a person never corrects their own membership (self_grant).
  ///
  /// Parameters:
  /// * [membershipId] - A membership of the resolved customer.
  /// * [correctMembershipRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Written] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Written>> correctMembership({ 
    required String membershipId,
    required CorrectMembershipRequest correctMembershipRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/memberships/{membershipId}'.replaceAll('{' r'membershipId' '}', encodeQueryParameter(_serializers, membershipId, const FullType(String)).toString());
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
      const _type = FullType(CorrectMembershipRequest);
      _bodyData = _serializers.serialize(correctMembershipRequest, specifiedType: _type);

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

    Written? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Written),
      ) as Written;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Written>(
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

  /// Creates a committee in a body
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. Needs idt.structure.manage in the parent committee, or in the body when there is none.
  ///
  /// Parameters:
  /// * [bodyId] - A body of the resolved customer.
  /// * [createOrgUnitRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Written] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Written>> createOrgUnit({ 
    required String bodyId,
    required CreateOrgUnitRequest createOrgUnitRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/bodies/{bodyId}/org-units'.replaceAll('{' r'bodyId' '}', encodeQueryParameter(_serializers, bodyId, const FullType(String)).toString());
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
      const _type = FullType(CreateOrgUnitRequest);
      _bodyData = _serializers.serialize(createOrgUnitRequest, specifiedType: _type);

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

    Written? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Written),
      ) as Written;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Written>(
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

  /// Creates a seat (an office) of a committee, with its own bundle of rights
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. An office always names a committee. The office&#39;s bundle (ofc_...) is created in the same transaction through the role domain.
  ///
  /// Parameters:
  /// * [bodyId] - A body of the resolved customer.
  /// * [createSeatRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [SeatWritten] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<SeatWritten>> createSeat({ 
    required String bodyId,
    required CreateSeatRequest createSeatRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/bodies/{bodyId}/seats'.replaceAll('{' r'bodyId' '}', encodeQueryParameter(_serializers, bodyId, const FullType(String)).toString());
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
      const _type = FullType(CreateSeatRequest);
      _bodyData = _serializers.serialize(createSeatRequest, specifiedType: _type);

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

    SeatWritten? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(SeatWritten),
      ) as SeatWritten;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<SeatWritten>(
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

  /// Ends a membership, planned or now
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. A person may end their own membership. Ending another person&#39;s membership needs a recent sign-in (or a fresh level-2 step-up): else 403 urn:gremion:problem:sign-in-again (sign_in_again).
  ///
  /// Parameters:
  /// * [membershipId] - A membership of the resolved customer.
  /// * [endMembershipRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Written] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Written>> endMembership({ 
    required String membershipId,
    required EndMembershipRequest endMembershipRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/memberships/{membershipId}/end'.replaceAll('{' r'membershipId' '}', encodeQueryParameter(_serializers, membershipId, const FullType(String)).toString());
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
      const _type = FullType(EndMembershipRequest);
      _bodyData = _serializers.serialize(endMembershipRequest, specifiedType: _type);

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

    Written? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Written),
      ) as Written;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Written>(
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

  /// Ends a tenure, planned or now
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. A person may end their own tenure.
  ///
  /// Parameters:
  /// * [tenureId] - A tenure of the resolved customer.
  /// * [endTenureRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Written] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Written>> endTenure({ 
    required String tenureId,
    required EndTenureRequest endTenureRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/tenures/{tenureId}/end'.replaceAll('{' r'tenureId' '}', encodeQueryParameter(_serializers, tenureId, const FullType(String)).toString());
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
      const _type = FullType(EndTenureRequest);
      _bodyData = _serializers.serialize(endTenureRequest, specifiedType: _type);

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

    Written? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Written),
      ) as Written;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Written>(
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

  /// Ends up to 200 tenures in one transaction
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. Atomic: one refusal, one unknown tenure, and none is ended.
  ///
  /// Parameters:
  /// * [endTenuresBulkRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [TenuresEnded] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<TenuresEnded>> endTenuresBulk({ 
    required EndTenuresBulkRequest endTenuresBulkRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/tenures/end-bulk';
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
      const _type = FullType(EndTenuresBulkRequest);
      _bodyData = _serializers.serialize(endTenuresBulkRequest, specifiedType: _type);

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

    TenuresEnded? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(TenuresEnded),
      ) as TenuresEnded;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<TenuresEnded>(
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

  /// Ensures the person of an identity-provider subject exists and is active (created, or found by subject or by e-mail address)
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. Idempotent. The caller needs idt.person.manage customer-wide, or idt.invite.send in the committee named by orgUnitId; a person never ensures their own account into a committee (self_grant).
  ///
  /// Parameters:
  /// * [ensurePersonRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [EnsuredPerson] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<EnsuredPerson>> ensurePerson({ 
    required EnsurePersonRequest ensurePersonRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/persons/ensure';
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
      const _type = FullType(EnsurePersonRequest);
      _bodyData = _serializers.serialize(ensurePersonRequest, specifiedType: _type);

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

    EnsuredPerson? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(EnsuredPerson),
      ) as EnsuredPerson;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<EnsuredPerson>(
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

  /// Starts a tenure: a person takes up an office
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. A person never takes an office for themselves (self_grant). An office names a committee (unit_required).
  ///
  /// Parameters:
  /// * [seatId] - A seat of the resolved customer.
  /// * [startTenureRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Written] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Written>> startTenure({ 
    required String seatId,
    required StartTenureRequest startTenureRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/seats/{seatId}/tenures'.replaceAll('{' r'seatId' '}', encodeQueryParameter(_serializers, seatId, const FullType(String)).toString());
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
      const _type = FullType(StartTenureRequest);
      _bodyData = _serializers.serialize(startTenureRequest, specifiedType: _type);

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

    Written? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Written),
      ) as Written;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Written>(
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

  /// Renames, moves or archives a committee, or sets what the ordinary members of a group may do
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. Archiving ends every live membership and tenure of the committee now and retires its seats, in the same transaction. Archiving a committee that holds other people needs a recent sign-in (or a fresh level-2 step-up): else 403 urn:gremion:problem:sign-in-again (sign_in_again).
  ///
  /// Parameters:
  /// * [orgUnitId] - A committee of the resolved customer.
  /// * [updateOrgUnitRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [Written] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<Written>> updateOrgUnit({ 
    required String orgUnitId,
    required UpdateOrgUnitRequest updateOrgUnitRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/org-units/{orgUnitId}'.replaceAll('{' r'orgUnitId' '}', encodeQueryParameter(_serializers, orgUnitId, const FullType(String)).toString());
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
      const _type = FullType(UpdateOrgUnitRequest);
      _bodyData = _serializers.serialize(updateOrgUnitRequest, specifiedType: _type);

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

    Written? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(Written),
      ) as Written;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<Written>(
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

  /// Changes a seat: title, grace period, committee, the role it confers, the rights of its bundle
  /// A person&#39;s write, as the person the token&#39;s subject belongs to. Asked of the policy decision point for the committee (or the customer) it is about, in the write&#39;s own transaction; a refusal writes nothing. A change of role, committee or grace period re-derives the grants of the open tenures in the same transaction. A person never adds rights to an office they hold or take up (self_grant).
  ///
  /// Parameters:
  /// * [seatId] - A seat of the resolved customer.
  /// * [updateSeatRequest] 
  /// * [xForwardedHost] - The customer's host, whole (Tenancy D1). Must equal Host. Absent on a module-caller request.
  /// * [xProxyTrust] - The proxy shared secret (TENANT_PROXY_SHARED_SECRET). Absent on a module-caller request.
  /// * [cancelToken] - A [CancelToken] that can be used to cancel the operation
  /// * [headers] - Can be used to add additional headers to the request
  /// * [extras] - Can be used to add flags to the request
  /// * [validateStatus] - A [ValidateStatus] callback that can be used to determine request success based on the HTTP status of the response
  /// * [onSendProgress] - A [ProgressCallback] that can be used to get the send progress
  /// * [onReceiveProgress] - A [ProgressCallback] that can be used to get the receive progress
  ///
  /// Returns a [Future] containing a [Response] with a [SeatWritten] as data
  /// Throws [DioException] if API call or serialization fails
  Future<Response<SeatWritten>> updateSeat({ 
    required String seatId,
    required UpdateSeatRequest updateSeatRequest,
    String? xForwardedHost,
    String? xProxyTrust,
    CancelToken? cancelToken,
    Map<String, dynamic>? headers,
    Map<String, dynamic>? extra,
    ValidateStatus? validateStatus,
    ProgressCallback? onSendProgress,
    ProgressCallback? onReceiveProgress,
  }) async {
    final _path = r'/api/v1/seats/{seatId}'.replaceAll('{' r'seatId' '}', encodeQueryParameter(_serializers, seatId, const FullType(String)).toString());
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
      const _type = FullType(UpdateSeatRequest);
      _bodyData = _serializers.serialize(updateSeatRequest, specifiedType: _type);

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

    SeatWritten? _responseData;

    try {
      final rawResponse = _response.data;
      _responseData = rawResponse == null ? null : _serializers.deserialize(
        rawResponse,
        specifiedType: const FullType(SeatWritten),
      ) as SeatWritten;

    } catch (error, stackTrace) {
      throw DioException(
        requestOptions: _response.requestOptions,
        response: _response,
        type: DioExceptionType.unknown,
        error: error,
        stackTrace: stackTrace,
      );
    }

    return Response<SeatWritten>(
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
