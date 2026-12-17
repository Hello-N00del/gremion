// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'ensure_person_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$EnsurePersonRequest extends EnsurePersonRequest {
  @override
  final String idpSubject;
  @override
  final String displayName;
  @override
  final String email;
  @override
  final String? orgUnitId;

  factory _$EnsurePersonRequest(
          [void Function(EnsurePersonRequestBuilder)? updates]) =>
      (EnsurePersonRequestBuilder()..update(updates))._build();

  _$EnsurePersonRequest._(
      {required this.idpSubject,
      required this.displayName,
      required this.email,
      this.orgUnitId})
      : super._();
  @override
  EnsurePersonRequest rebuild(
          void Function(EnsurePersonRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  EnsurePersonRequestBuilder toBuilder() =>
      EnsurePersonRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is EnsurePersonRequest &&
        idpSubject == other.idpSubject &&
        displayName == other.displayName &&
        email == other.email &&
        orgUnitId == other.orgUnitId;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, idpSubject.hashCode);
    _$hash = $jc(_$hash, displayName.hashCode);
    _$hash = $jc(_$hash, email.hashCode);
    _$hash = $jc(_$hash, orgUnitId.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'EnsurePersonRequest')
          ..add('idpSubject', idpSubject)
          ..add('displayName', displayName)
          ..add('email', email)
          ..add('orgUnitId', orgUnitId))
        .toString();
  }
}

class EnsurePersonRequestBuilder
    implements Builder<EnsurePersonRequest, EnsurePersonRequestBuilder> {
  _$EnsurePersonRequest? _$v;

  String? _idpSubject;
  String? get idpSubject => _$this._idpSubject;
  set idpSubject(String? idpSubject) => _$this._idpSubject = idpSubject;

  String? _displayName;
  String? get displayName => _$this._displayName;
  set displayName(String? displayName) => _$this._displayName = displayName;

  String? _email;
  String? get email => _$this._email;
  set email(String? email) => _$this._email = email;

  String? _orgUnitId;
  String? get orgUnitId => _$this._orgUnitId;
  set orgUnitId(String? orgUnitId) => _$this._orgUnitId = orgUnitId;

  EnsurePersonRequestBuilder() {
    EnsurePersonRequest._defaults(this);
  }

  EnsurePersonRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _idpSubject = $v.idpSubject;
      _displayName = $v.displayName;
      _email = $v.email;
      _orgUnitId = $v.orgUnitId;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(EnsurePersonRequest other) {
    _$v = other as _$EnsurePersonRequest;
  }

  @override
  void update(void Function(EnsurePersonRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  EnsurePersonRequest build() => _build();

  _$EnsurePersonRequest _build() {
    final _$result = _$v ??
        _$EnsurePersonRequest._(
          idpSubject: BuiltValueNullFieldError.checkNotNull(
              idpSubject, r'EnsurePersonRequest', 'idpSubject'),
          displayName: BuiltValueNullFieldError.checkNotNull(
              displayName, r'EnsurePersonRequest', 'displayName'),
          email: BuiltValueNullFieldError.checkNotNull(
              email, r'EnsurePersonRequest', 'email'),
          orgUnitId: orgUnitId,
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
