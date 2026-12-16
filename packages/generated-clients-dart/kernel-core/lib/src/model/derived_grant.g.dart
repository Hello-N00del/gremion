// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'derived_grant.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const DerivedGrantSource_Enum _$derivedGrantSourceEnum_membershipDefault =
    const DerivedGrantSource_Enum._('membershipDefault');
const DerivedGrantSource_Enum _$derivedGrantSourceEnum_seatTenure =
    const DerivedGrantSource_Enum._('seatTenure');
const DerivedGrantSource_Enum _$derivedGrantSourceEnum_unknownDefaultOpenApi =
    const DerivedGrantSource_Enum._('unknownDefaultOpenApi');

DerivedGrantSource_Enum _$derivedGrantSourceEnumValueOf(String name) {
  switch (name) {
    case 'membershipDefault':
      return _$derivedGrantSourceEnum_membershipDefault;
    case 'seatTenure':
      return _$derivedGrantSourceEnum_seatTenure;
    case 'unknownDefaultOpenApi':
      return _$derivedGrantSourceEnum_unknownDefaultOpenApi;
    default:
      return _$derivedGrantSourceEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<DerivedGrantSource_Enum> _$derivedGrantSourceEnumValues =
    BuiltSet<DerivedGrantSource_Enum>(const <DerivedGrantSource_Enum>[
  _$derivedGrantSourceEnum_membershipDefault,
  _$derivedGrantSourceEnum_seatTenure,
  _$derivedGrantSourceEnum_unknownDefaultOpenApi,
]);

const DerivedGrantOriginKindEnum _$derivedGrantOriginKindEnum_membership =
    const DerivedGrantOriginKindEnum._('membership');
const DerivedGrantOriginKindEnum _$derivedGrantOriginKindEnum_tenure =
    const DerivedGrantOriginKindEnum._('tenure');
const DerivedGrantOriginKindEnum
    _$derivedGrantOriginKindEnum_unknownDefaultOpenApi =
    const DerivedGrantOriginKindEnum._('unknownDefaultOpenApi');

DerivedGrantOriginKindEnum _$derivedGrantOriginKindEnumValueOf(String name) {
  switch (name) {
    case 'membership':
      return _$derivedGrantOriginKindEnum_membership;
    case 'tenure':
      return _$derivedGrantOriginKindEnum_tenure;
    case 'unknownDefaultOpenApi':
      return _$derivedGrantOriginKindEnum_unknownDefaultOpenApi;
    default:
      return _$derivedGrantOriginKindEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<DerivedGrantOriginKindEnum> _$derivedGrantOriginKindEnumValues =
    BuiltSet<DerivedGrantOriginKindEnum>(const <DerivedGrantOriginKindEnum>[
  _$derivedGrantOriginKindEnum_membership,
  _$derivedGrantOriginKindEnum_tenure,
  _$derivedGrantOriginKindEnum_unknownDefaultOpenApi,
]);

const DerivedGrantStateEnum _$derivedGrantStateEnum_scheduled =
    const DerivedGrantStateEnum._('scheduled');
const DerivedGrantStateEnum _$derivedGrantStateEnum_active =
    const DerivedGrantStateEnum._('active');
const DerivedGrantStateEnum _$derivedGrantStateEnum_unknownDefaultOpenApi =
    const DerivedGrantStateEnum._('unknownDefaultOpenApi');

DerivedGrantStateEnum _$derivedGrantStateEnumValueOf(String name) {
  switch (name) {
    case 'scheduled':
      return _$derivedGrantStateEnum_scheduled;
    case 'active':
      return _$derivedGrantStateEnum_active;
    case 'unknownDefaultOpenApi':
      return _$derivedGrantStateEnum_unknownDefaultOpenApi;
    default:
      return _$derivedGrantStateEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<DerivedGrantStateEnum> _$derivedGrantStateEnumValues =
    BuiltSet<DerivedGrantStateEnum>(const <DerivedGrantStateEnum>[
  _$derivedGrantStateEnum_scheduled,
  _$derivedGrantStateEnum_active,
  _$derivedGrantStateEnum_unknownDefaultOpenApi,
]);

Serializer<DerivedGrantSource_Enum> _$derivedGrantSourceEnumSerializer =
    _$DerivedGrantSource_EnumSerializer();
Serializer<DerivedGrantOriginKindEnum> _$derivedGrantOriginKindEnumSerializer =
    _$DerivedGrantOriginKindEnumSerializer();
Serializer<DerivedGrantStateEnum> _$derivedGrantStateEnumSerializer =
    _$DerivedGrantStateEnumSerializer();

class _$DerivedGrantSource_EnumSerializer
    implements PrimitiveSerializer<DerivedGrantSource_Enum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'membershipDefault': 'membership_default',
    'seatTenure': 'seat_tenure',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'membership_default': 'membershipDefault',
    'seat_tenure': 'seatTenure',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[DerivedGrantSource_Enum];
  @override
  final String wireName = 'DerivedGrantSource_Enum';

  @override
  Object serialize(Serializers serializers, DerivedGrantSource_Enum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  DerivedGrantSource_Enum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      DerivedGrantSource_Enum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$DerivedGrantOriginKindEnumSerializer
    implements PrimitiveSerializer<DerivedGrantOriginKindEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'membership': 'membership',
    'tenure': 'tenure',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'membership': 'membership',
    'tenure': 'tenure',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[DerivedGrantOriginKindEnum];
  @override
  final String wireName = 'DerivedGrantOriginKindEnum';

  @override
  Object serialize(Serializers serializers, DerivedGrantOriginKindEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  DerivedGrantOriginKindEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      DerivedGrantOriginKindEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$DerivedGrantStateEnumSerializer
    implements PrimitiveSerializer<DerivedGrantStateEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'scheduled': 'scheduled',
    'active': 'active',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'scheduled': 'scheduled',
    'active': 'active',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[DerivedGrantStateEnum];
  @override
  final String wireName = 'DerivedGrantStateEnum';

  @override
  Object serialize(Serializers serializers, DerivedGrantStateEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  DerivedGrantStateEnum deserialize(Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      DerivedGrantStateEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$DerivedGrant extends DerivedGrant {
  @override
  final String grantId;
  @override
  final String bodyId;
  @override
  final String subjectPersonId;
  @override
  final String key;
  @override
  final DerivedGrantSource_Enum source_;
  @override
  final DerivedGrantOriginKindEnum originKind;
  @override
  final String originId;
  @override
  final String? resourceKind;
  @override
  final String? resourceId;
  @override
  final String validFrom;
  @override
  final String? validUntil;
  @override
  final DerivedGrantStateEnum state;

  factory _$DerivedGrant([void Function(DerivedGrantBuilder)? updates]) =>
      (DerivedGrantBuilder()..update(updates))._build();

  _$DerivedGrant._(
      {required this.grantId,
      required this.bodyId,
      required this.subjectPersonId,
      required this.key,
      required this.source_,
      required this.originKind,
      required this.originId,
      this.resourceKind,
      this.resourceId,
      required this.validFrom,
      this.validUntil,
      required this.state})
      : super._();
  @override
  DerivedGrant rebuild(void Function(DerivedGrantBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  DerivedGrantBuilder toBuilder() => DerivedGrantBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is DerivedGrant &&
        grantId == other.grantId &&
        bodyId == other.bodyId &&
        subjectPersonId == other.subjectPersonId &&
        key == other.key &&
        source_ == other.source_ &&
        originKind == other.originKind &&
        originId == other.originId &&
        resourceKind == other.resourceKind &&
        resourceId == other.resourceId &&
        validFrom == other.validFrom &&
        validUntil == other.validUntil &&
        state == other.state;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, grantId.hashCode);
    _$hash = $jc(_$hash, bodyId.hashCode);
    _$hash = $jc(_$hash, subjectPersonId.hashCode);
    _$hash = $jc(_$hash, key.hashCode);
    _$hash = $jc(_$hash, source_.hashCode);
    _$hash = $jc(_$hash, originKind.hashCode);
    _$hash = $jc(_$hash, originId.hashCode);
    _$hash = $jc(_$hash, resourceKind.hashCode);
    _$hash = $jc(_$hash, resourceId.hashCode);
    _$hash = $jc(_$hash, validFrom.hashCode);
    _$hash = $jc(_$hash, validUntil.hashCode);
    _$hash = $jc(_$hash, state.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'DerivedGrant')
          ..add('grantId', grantId)
          ..add('bodyId', bodyId)
          ..add('subjectPersonId', subjectPersonId)
          ..add('key', key)
          ..add('source_', source_)
          ..add('originKind', originKind)
          ..add('originId', originId)
          ..add('resourceKind', resourceKind)
          ..add('resourceId', resourceId)
          ..add('validFrom', validFrom)
          ..add('validUntil', validUntil)
          ..add('state', state))
        .toString();
  }
}

class DerivedGrantBuilder
    implements Builder<DerivedGrant, DerivedGrantBuilder> {
  _$DerivedGrant? _$v;

  String? _grantId;
  String? get grantId => _$this._grantId;
  set grantId(String? grantId) => _$this._grantId = grantId;

  String? _bodyId;
  String? get bodyId => _$this._bodyId;
  set bodyId(String? bodyId) => _$this._bodyId = bodyId;

  String? _subjectPersonId;
  String? get subjectPersonId => _$this._subjectPersonId;
  set subjectPersonId(String? subjectPersonId) =>
      _$this._subjectPersonId = subjectPersonId;

  String? _key;
  String? get key => _$this._key;
  set key(String? key) => _$this._key = key;

  DerivedGrantSource_Enum? _source_;
  DerivedGrantSource_Enum? get source_ => _$this._source_;
  set source_(DerivedGrantSource_Enum? source_) => _$this._source_ = source_;

  DerivedGrantOriginKindEnum? _originKind;
  DerivedGrantOriginKindEnum? get originKind => _$this._originKind;
  set originKind(DerivedGrantOriginKindEnum? originKind) =>
      _$this._originKind = originKind;

  String? _originId;
  String? get originId => _$this._originId;
  set originId(String? originId) => _$this._originId = originId;

  String? _resourceKind;
  String? get resourceKind => _$this._resourceKind;
  set resourceKind(String? resourceKind) => _$this._resourceKind = resourceKind;

  String? _resourceId;
  String? get resourceId => _$this._resourceId;
  set resourceId(String? resourceId) => _$this._resourceId = resourceId;

  String? _validFrom;
  String? get validFrom => _$this._validFrom;
  set validFrom(String? validFrom) => _$this._validFrom = validFrom;

  String? _validUntil;
  String? get validUntil => _$this._validUntil;
  set validUntil(String? validUntil) => _$this._validUntil = validUntil;

  DerivedGrantStateEnum? _state;
  DerivedGrantStateEnum? get state => _$this._state;
  set state(DerivedGrantStateEnum? state) => _$this._state = state;

  DerivedGrantBuilder() {
    DerivedGrant._defaults(this);
  }

  DerivedGrantBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _grantId = $v.grantId;
      _bodyId = $v.bodyId;
      _subjectPersonId = $v.subjectPersonId;
      _key = $v.key;
      _source_ = $v.source_;
      _originKind = $v.originKind;
      _originId = $v.originId;
      _resourceKind = $v.resourceKind;
      _resourceId = $v.resourceId;
      _validFrom = $v.validFrom;
      _validUntil = $v.validUntil;
      _state = $v.state;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(DerivedGrant other) {
    _$v = other as _$DerivedGrant;
  }

  @override
  void update(void Function(DerivedGrantBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  DerivedGrant build() => _build();

  _$DerivedGrant _build() {
    final _$result = _$v ??
        _$DerivedGrant._(
          grantId: BuiltValueNullFieldError.checkNotNull(
              grantId, r'DerivedGrant', 'grantId'),
          bodyId: BuiltValueNullFieldError.checkNotNull(
              bodyId, r'DerivedGrant', 'bodyId'),
          subjectPersonId: BuiltValueNullFieldError.checkNotNull(
              subjectPersonId, r'DerivedGrant', 'subjectPersonId'),
          key: BuiltValueNullFieldError.checkNotNull(
              key, r'DerivedGrant', 'key'),
          source_: BuiltValueNullFieldError.checkNotNull(
              source_, r'DerivedGrant', 'source_'),
          originKind: BuiltValueNullFieldError.checkNotNull(
              originKind, r'DerivedGrant', 'originKind'),
          originId: BuiltValueNullFieldError.checkNotNull(
              originId, r'DerivedGrant', 'originId'),
          resourceKind: resourceKind,
          resourceId: resourceId,
          validFrom: BuiltValueNullFieldError.checkNotNull(
              validFrom, r'DerivedGrant', 'validFrom'),
          validUntil: validUntil,
          state: BuiltValueNullFieldError.checkNotNull(
              state, r'DerivedGrant', 'state'),
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
