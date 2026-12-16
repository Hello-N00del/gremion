// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'role.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const RoleScopeLevelEnum _$roleScopeLevelEnum_body =
    const RoleScopeLevelEnum._('body');
const RoleScopeLevelEnum _$roleScopeLevelEnum_customer =
    const RoleScopeLevelEnum._('customer');
const RoleScopeLevelEnum _$roleScopeLevelEnum_unknownDefaultOpenApi =
    const RoleScopeLevelEnum._('unknownDefaultOpenApi');

RoleScopeLevelEnum _$roleScopeLevelEnumValueOf(String name) {
  switch (name) {
    case 'body':
      return _$roleScopeLevelEnum_body;
    case 'customer':
      return _$roleScopeLevelEnum_customer;
    case 'unknownDefaultOpenApi':
      return _$roleScopeLevelEnum_unknownDefaultOpenApi;
    default:
      return _$roleScopeLevelEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<RoleScopeLevelEnum> _$roleScopeLevelEnumValues =
    BuiltSet<RoleScopeLevelEnum>(const <RoleScopeLevelEnum>[
  _$roleScopeLevelEnum_body,
  _$roleScopeLevelEnum_customer,
  _$roleScopeLevelEnum_unknownDefaultOpenApi,
]);

const RoleOriginEnum _$roleOriginEnum_vendorDefault =
    const RoleOriginEnum._('vendorDefault');
const RoleOriginEnum _$roleOriginEnum_customerDefined =
    const RoleOriginEnum._('customerDefined');
const RoleOriginEnum _$roleOriginEnum_unknownDefaultOpenApi =
    const RoleOriginEnum._('unknownDefaultOpenApi');

RoleOriginEnum _$roleOriginEnumValueOf(String name) {
  switch (name) {
    case 'vendorDefault':
      return _$roleOriginEnum_vendorDefault;
    case 'customerDefined':
      return _$roleOriginEnum_customerDefined;
    case 'unknownDefaultOpenApi':
      return _$roleOriginEnum_unknownDefaultOpenApi;
    default:
      return _$roleOriginEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<RoleOriginEnum> _$roleOriginEnumValues =
    BuiltSet<RoleOriginEnum>(const <RoleOriginEnum>[
  _$roleOriginEnum_vendorDefault,
  _$roleOriginEnum_customerDefined,
  _$roleOriginEnum_unknownDefaultOpenApi,
]);

const RoleStateEnum _$roleStateEnum_active = const RoleStateEnum._('active');
const RoleStateEnum _$roleStateEnum_retired = const RoleStateEnum._('retired');
const RoleStateEnum _$roleStateEnum_unknownDefaultOpenApi =
    const RoleStateEnum._('unknownDefaultOpenApi');

RoleStateEnum _$roleStateEnumValueOf(String name) {
  switch (name) {
    case 'active':
      return _$roleStateEnum_active;
    case 'retired':
      return _$roleStateEnum_retired;
    case 'unknownDefaultOpenApi':
      return _$roleStateEnum_unknownDefaultOpenApi;
    default:
      return _$roleStateEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<RoleStateEnum> _$roleStateEnumValues =
    BuiltSet<RoleStateEnum>(const <RoleStateEnum>[
  _$roleStateEnum_active,
  _$roleStateEnum_retired,
  _$roleStateEnum_unknownDefaultOpenApi,
]);

Serializer<RoleScopeLevelEnum> _$roleScopeLevelEnumSerializer =
    _$RoleScopeLevelEnumSerializer();
Serializer<RoleOriginEnum> _$roleOriginEnumSerializer =
    _$RoleOriginEnumSerializer();
Serializer<RoleStateEnum> _$roleStateEnumSerializer =
    _$RoleStateEnumSerializer();

class _$RoleScopeLevelEnumSerializer
    implements PrimitiveSerializer<RoleScopeLevelEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'body': 'body',
    'customer': 'customer',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'body': 'body',
    'customer': 'customer',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[RoleScopeLevelEnum];
  @override
  final String wireName = 'RoleScopeLevelEnum';

  @override
  Object serialize(Serializers serializers, RoleScopeLevelEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  RoleScopeLevelEnum deserialize(Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      RoleScopeLevelEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$RoleOriginEnumSerializer
    implements PrimitiveSerializer<RoleOriginEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'vendorDefault': 'vendor_default',
    'customerDefined': 'customer_defined',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'vendor_default': 'vendorDefault',
    'customer_defined': 'customerDefined',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[RoleOriginEnum];
  @override
  final String wireName = 'RoleOriginEnum';

  @override
  Object serialize(Serializers serializers, RoleOriginEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  RoleOriginEnum deserialize(Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      RoleOriginEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$RoleStateEnumSerializer implements PrimitiveSerializer<RoleStateEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'active': 'active',
    'retired': 'retired',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'active': 'active',
    'retired': 'retired',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[RoleStateEnum];
  @override
  final String wireName = 'RoleStateEnum';

  @override
  Object serialize(Serializers serializers, RoleStateEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  RoleStateEnum deserialize(Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      RoleStateEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$Role extends Role {
  @override
  final String roleKey;
  @override
  final String labelDe;
  @override
  final String labelEn;
  @override
  final RoleScopeLevelEnum scopeLevel;
  @override
  final bool privileged;
  @override
  final BuiltList<String> capabilityKeys;
  @override
  final RoleOriginEnum origin;
  @override
  final RoleStateEnum state;
  @override
  final String? ownerOrgUnitId;
  @override
  final int rowVersion;

  factory _$Role([void Function(RoleBuilder)? updates]) =>
      (RoleBuilder()..update(updates))._build();

  _$Role._(
      {required this.roleKey,
      required this.labelDe,
      required this.labelEn,
      required this.scopeLevel,
      required this.privileged,
      required this.capabilityKeys,
      required this.origin,
      required this.state,
      this.ownerOrgUnitId,
      required this.rowVersion})
      : super._();
  @override
  Role rebuild(void Function(RoleBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  RoleBuilder toBuilder() => RoleBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is Role &&
        roleKey == other.roleKey &&
        labelDe == other.labelDe &&
        labelEn == other.labelEn &&
        scopeLevel == other.scopeLevel &&
        privileged == other.privileged &&
        capabilityKeys == other.capabilityKeys &&
        origin == other.origin &&
        state == other.state &&
        ownerOrgUnitId == other.ownerOrgUnitId &&
        rowVersion == other.rowVersion;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, roleKey.hashCode);
    _$hash = $jc(_$hash, labelDe.hashCode);
    _$hash = $jc(_$hash, labelEn.hashCode);
    _$hash = $jc(_$hash, scopeLevel.hashCode);
    _$hash = $jc(_$hash, privileged.hashCode);
    _$hash = $jc(_$hash, capabilityKeys.hashCode);
    _$hash = $jc(_$hash, origin.hashCode);
    _$hash = $jc(_$hash, state.hashCode);
    _$hash = $jc(_$hash, ownerOrgUnitId.hashCode);
    _$hash = $jc(_$hash, rowVersion.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'Role')
          ..add('roleKey', roleKey)
          ..add('labelDe', labelDe)
          ..add('labelEn', labelEn)
          ..add('scopeLevel', scopeLevel)
          ..add('privileged', privileged)
          ..add('capabilityKeys', capabilityKeys)
          ..add('origin', origin)
          ..add('state', state)
          ..add('ownerOrgUnitId', ownerOrgUnitId)
          ..add('rowVersion', rowVersion))
        .toString();
  }
}

class RoleBuilder implements Builder<Role, RoleBuilder> {
  _$Role? _$v;

  String? _roleKey;
  String? get roleKey => _$this._roleKey;
  set roleKey(String? roleKey) => _$this._roleKey = roleKey;

  String? _labelDe;
  String? get labelDe => _$this._labelDe;
  set labelDe(String? labelDe) => _$this._labelDe = labelDe;

  String? _labelEn;
  String? get labelEn => _$this._labelEn;
  set labelEn(String? labelEn) => _$this._labelEn = labelEn;

  RoleScopeLevelEnum? _scopeLevel;
  RoleScopeLevelEnum? get scopeLevel => _$this._scopeLevel;
  set scopeLevel(RoleScopeLevelEnum? scopeLevel) =>
      _$this._scopeLevel = scopeLevel;

  bool? _privileged;
  bool? get privileged => _$this._privileged;
  set privileged(bool? privileged) => _$this._privileged = privileged;

  ListBuilder<String>? _capabilityKeys;
  ListBuilder<String> get capabilityKeys =>
      _$this._capabilityKeys ??= ListBuilder<String>();
  set capabilityKeys(ListBuilder<String>? capabilityKeys) =>
      _$this._capabilityKeys = capabilityKeys;

  RoleOriginEnum? _origin;
  RoleOriginEnum? get origin => _$this._origin;
  set origin(RoleOriginEnum? origin) => _$this._origin = origin;

  RoleStateEnum? _state;
  RoleStateEnum? get state => _$this._state;
  set state(RoleStateEnum? state) => _$this._state = state;

  String? _ownerOrgUnitId;
  String? get ownerOrgUnitId => _$this._ownerOrgUnitId;
  set ownerOrgUnitId(String? ownerOrgUnitId) =>
      _$this._ownerOrgUnitId = ownerOrgUnitId;

  int? _rowVersion;
  int? get rowVersion => _$this._rowVersion;
  set rowVersion(int? rowVersion) => _$this._rowVersion = rowVersion;

  RoleBuilder() {
    Role._defaults(this);
  }

  RoleBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _roleKey = $v.roleKey;
      _labelDe = $v.labelDe;
      _labelEn = $v.labelEn;
      _scopeLevel = $v.scopeLevel;
      _privileged = $v.privileged;
      _capabilityKeys = $v.capabilityKeys.toBuilder();
      _origin = $v.origin;
      _state = $v.state;
      _ownerOrgUnitId = $v.ownerOrgUnitId;
      _rowVersion = $v.rowVersion;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(Role other) {
    _$v = other as _$Role;
  }

  @override
  void update(void Function(RoleBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  Role build() => _build();

  _$Role _build() {
    _$Role _$result;
    try {
      _$result = _$v ??
          _$Role._(
            roleKey: BuiltValueNullFieldError.checkNotNull(
                roleKey, r'Role', 'roleKey'),
            labelDe: BuiltValueNullFieldError.checkNotNull(
                labelDe, r'Role', 'labelDe'),
            labelEn: BuiltValueNullFieldError.checkNotNull(
                labelEn, r'Role', 'labelEn'),
            scopeLevel: BuiltValueNullFieldError.checkNotNull(
                scopeLevel, r'Role', 'scopeLevel'),
            privileged: BuiltValueNullFieldError.checkNotNull(
                privileged, r'Role', 'privileged'),
            capabilityKeys: capabilityKeys.build(),
            origin: BuiltValueNullFieldError.checkNotNull(
                origin, r'Role', 'origin'),
            state:
                BuiltValueNullFieldError.checkNotNull(state, r'Role', 'state'),
            ownerOrgUnitId: ownerOrgUnitId,
            rowVersion: BuiltValueNullFieldError.checkNotNull(
                rowVersion, r'Role', 'rowVersion'),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'capabilityKeys';
        capabilityKeys.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(r'Role', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
