// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'update_org_unit_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const UpdateOrgUnitRequestStateEnum _$updateOrgUnitRequestStateEnum_archived =
    const UpdateOrgUnitRequestStateEnum._('archived');
const UpdateOrgUnitRequestStateEnum
    _$updateOrgUnitRequestStateEnum_unknownDefaultOpenApi =
    const UpdateOrgUnitRequestStateEnum._('unknownDefaultOpenApi');

UpdateOrgUnitRequestStateEnum _$updateOrgUnitRequestStateEnumValueOf(
    String name) {
  switch (name) {
    case 'archived':
      return _$updateOrgUnitRequestStateEnum_archived;
    case 'unknownDefaultOpenApi':
      return _$updateOrgUnitRequestStateEnum_unknownDefaultOpenApi;
    default:
      return _$updateOrgUnitRequestStateEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<UpdateOrgUnitRequestStateEnum>
    _$updateOrgUnitRequestStateEnumValues = BuiltSet<
        UpdateOrgUnitRequestStateEnum>(const <UpdateOrgUnitRequestStateEnum>[
  _$updateOrgUnitRequestStateEnum_archived,
  _$updateOrgUnitRequestStateEnum_unknownDefaultOpenApi,
]);

Serializer<UpdateOrgUnitRequestStateEnum>
    _$updateOrgUnitRequestStateEnumSerializer =
    _$UpdateOrgUnitRequestStateEnumSerializer();

class _$UpdateOrgUnitRequestStateEnumSerializer
    implements PrimitiveSerializer<UpdateOrgUnitRequestStateEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'archived': 'archived',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'archived': 'archived',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[UpdateOrgUnitRequestStateEnum];
  @override
  final String wireName = 'UpdateOrgUnitRequestStateEnum';

  @override
  Object serialize(
          Serializers serializers, UpdateOrgUnitRequestStateEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  UpdateOrgUnitRequestStateEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      UpdateOrgUnitRequestStateEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$UpdateOrgUnitRequest extends UpdateOrgUnitRequest {
  @override
  final String? name;
  @override
  final String? parentOrgUnitId;
  @override
  final UpdateOrgUnitRequestStateEnum? state;
  @override
  final String? memberRoleKey;
  @override
  final int? expectedVersion;

  factory _$UpdateOrgUnitRequest(
          [void Function(UpdateOrgUnitRequestBuilder)? updates]) =>
      (UpdateOrgUnitRequestBuilder()..update(updates))._build();

  _$UpdateOrgUnitRequest._(
      {this.name,
      this.parentOrgUnitId,
      this.state,
      this.memberRoleKey,
      this.expectedVersion})
      : super._();
  @override
  UpdateOrgUnitRequest rebuild(
          void Function(UpdateOrgUnitRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  UpdateOrgUnitRequestBuilder toBuilder() =>
      UpdateOrgUnitRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is UpdateOrgUnitRequest &&
        name == other.name &&
        parentOrgUnitId == other.parentOrgUnitId &&
        state == other.state &&
        memberRoleKey == other.memberRoleKey &&
        expectedVersion == other.expectedVersion;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, name.hashCode);
    _$hash = $jc(_$hash, parentOrgUnitId.hashCode);
    _$hash = $jc(_$hash, state.hashCode);
    _$hash = $jc(_$hash, memberRoleKey.hashCode);
    _$hash = $jc(_$hash, expectedVersion.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'UpdateOrgUnitRequest')
          ..add('name', name)
          ..add('parentOrgUnitId', parentOrgUnitId)
          ..add('state', state)
          ..add('memberRoleKey', memberRoleKey)
          ..add('expectedVersion', expectedVersion))
        .toString();
  }
}

class UpdateOrgUnitRequestBuilder
    implements Builder<UpdateOrgUnitRequest, UpdateOrgUnitRequestBuilder> {
  _$UpdateOrgUnitRequest? _$v;

  String? _name;
  String? get name => _$this._name;
  set name(String? name) => _$this._name = name;

  String? _parentOrgUnitId;
  String? get parentOrgUnitId => _$this._parentOrgUnitId;
  set parentOrgUnitId(String? parentOrgUnitId) =>
      _$this._parentOrgUnitId = parentOrgUnitId;

  UpdateOrgUnitRequestStateEnum? _state;
  UpdateOrgUnitRequestStateEnum? get state => _$this._state;
  set state(UpdateOrgUnitRequestStateEnum? state) => _$this._state = state;

  String? _memberRoleKey;
  String? get memberRoleKey => _$this._memberRoleKey;
  set memberRoleKey(String? memberRoleKey) =>
      _$this._memberRoleKey = memberRoleKey;

  int? _expectedVersion;
  int? get expectedVersion => _$this._expectedVersion;
  set expectedVersion(int? expectedVersion) =>
      _$this._expectedVersion = expectedVersion;

  UpdateOrgUnitRequestBuilder() {
    UpdateOrgUnitRequest._defaults(this);
  }

  UpdateOrgUnitRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _name = $v.name;
      _parentOrgUnitId = $v.parentOrgUnitId;
      _state = $v.state;
      _memberRoleKey = $v.memberRoleKey;
      _expectedVersion = $v.expectedVersion;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(UpdateOrgUnitRequest other) {
    _$v = other as _$UpdateOrgUnitRequest;
  }

  @override
  void update(void Function(UpdateOrgUnitRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  UpdateOrgUnitRequest build() => _build();

  _$UpdateOrgUnitRequest _build() {
    final _$result = _$v ??
        _$UpdateOrgUnitRequest._(
          name: name,
          parentOrgUnitId: parentOrgUnitId,
          state: state,
          memberRoleKey: memberRoleKey,
          expectedVersion: expectedVersion,
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
