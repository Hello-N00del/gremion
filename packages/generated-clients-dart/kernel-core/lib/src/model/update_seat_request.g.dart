// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'update_seat_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

class _$UpdateSeatRequest extends UpdateSeatRequest {
  @override
  final String? title;
  @override
  final int? graceDays;
  @override
  final String? orgUnitId;
  @override
  final String? conferredRoleKey;
  @override
  final BuiltList<String>? capabilityKeys;
  @override
  final int? expectedVersion;

  factory _$UpdateSeatRequest(
          [void Function(UpdateSeatRequestBuilder)? updates]) =>
      (UpdateSeatRequestBuilder()..update(updates))._build();

  _$UpdateSeatRequest._(
      {this.title,
      this.graceDays,
      this.orgUnitId,
      this.conferredRoleKey,
      this.capabilityKeys,
      this.expectedVersion})
      : super._();
  @override
  UpdateSeatRequest rebuild(void Function(UpdateSeatRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  UpdateSeatRequestBuilder toBuilder() =>
      UpdateSeatRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is UpdateSeatRequest &&
        title == other.title &&
        graceDays == other.graceDays &&
        orgUnitId == other.orgUnitId &&
        conferredRoleKey == other.conferredRoleKey &&
        capabilityKeys == other.capabilityKeys &&
        expectedVersion == other.expectedVersion;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, title.hashCode);
    _$hash = $jc(_$hash, graceDays.hashCode);
    _$hash = $jc(_$hash, orgUnitId.hashCode);
    _$hash = $jc(_$hash, conferredRoleKey.hashCode);
    _$hash = $jc(_$hash, capabilityKeys.hashCode);
    _$hash = $jc(_$hash, expectedVersion.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'UpdateSeatRequest')
          ..add('title', title)
          ..add('graceDays', graceDays)
          ..add('orgUnitId', orgUnitId)
          ..add('conferredRoleKey', conferredRoleKey)
          ..add('capabilityKeys', capabilityKeys)
          ..add('expectedVersion', expectedVersion))
        .toString();
  }
}

class UpdateSeatRequestBuilder
    implements Builder<UpdateSeatRequest, UpdateSeatRequestBuilder> {
  _$UpdateSeatRequest? _$v;

  String? _title;
  String? get title => _$this._title;
  set title(String? title) => _$this._title = title;

  int? _graceDays;
  int? get graceDays => _$this._graceDays;
  set graceDays(int? graceDays) => _$this._graceDays = graceDays;

  String? _orgUnitId;
  String? get orgUnitId => _$this._orgUnitId;
  set orgUnitId(String? orgUnitId) => _$this._orgUnitId = orgUnitId;

  String? _conferredRoleKey;
  String? get conferredRoleKey => _$this._conferredRoleKey;
  set conferredRoleKey(String? conferredRoleKey) =>
      _$this._conferredRoleKey = conferredRoleKey;

  ListBuilder<String>? _capabilityKeys;
  ListBuilder<String> get capabilityKeys =>
      _$this._capabilityKeys ??= ListBuilder<String>();
  set capabilityKeys(ListBuilder<String>? capabilityKeys) =>
      _$this._capabilityKeys = capabilityKeys;

  int? _expectedVersion;
  int? get expectedVersion => _$this._expectedVersion;
  set expectedVersion(int? expectedVersion) =>
      _$this._expectedVersion = expectedVersion;

  UpdateSeatRequestBuilder() {
    UpdateSeatRequest._defaults(this);
  }

  UpdateSeatRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _title = $v.title;
      _graceDays = $v.graceDays;
      _orgUnitId = $v.orgUnitId;
      _conferredRoleKey = $v.conferredRoleKey;
      _capabilityKeys = $v.capabilityKeys?.toBuilder();
      _expectedVersion = $v.expectedVersion;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(UpdateSeatRequest other) {
    _$v = other as _$UpdateSeatRequest;
  }

  @override
  void update(void Function(UpdateSeatRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  UpdateSeatRequest build() => _build();

  _$UpdateSeatRequest _build() {
    _$UpdateSeatRequest _$result;
    try {
      _$result = _$v ??
          _$UpdateSeatRequest._(
            title: title,
            graceDays: graceDays,
            orgUnitId: orgUnitId,
            conferredRoleKey: conferredRoleKey,
            capabilityKeys: _capabilityKeys?.build(),
            expectedVersion: expectedVersion,
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'capabilityKeys';
        _capabilityKeys?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'UpdateSeatRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
