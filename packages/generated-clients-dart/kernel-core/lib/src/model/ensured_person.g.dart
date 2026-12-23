// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'ensured_person.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const EnsuredPersonAccountStateEnum _$ensuredPersonAccountStateEnum_invited =
    const EnsuredPersonAccountStateEnum._('invited');
const EnsuredPersonAccountStateEnum _$ensuredPersonAccountStateEnum_active =
    const EnsuredPersonAccountStateEnum._('active');
const EnsuredPersonAccountStateEnum _$ensuredPersonAccountStateEnum_disabled =
    const EnsuredPersonAccountStateEnum._('disabled');
const EnsuredPersonAccountStateEnum
    _$ensuredPersonAccountStateEnum_unknownDefaultOpenApi =
    const EnsuredPersonAccountStateEnum._('unknownDefaultOpenApi');

EnsuredPersonAccountStateEnum _$ensuredPersonAccountStateEnumValueOf(
    String name) {
  switch (name) {
    case 'invited':
      return _$ensuredPersonAccountStateEnum_invited;
    case 'active':
      return _$ensuredPersonAccountStateEnum_active;
    case 'disabled':
      return _$ensuredPersonAccountStateEnum_disabled;
    case 'unknownDefaultOpenApi':
      return _$ensuredPersonAccountStateEnum_unknownDefaultOpenApi;
    default:
      return _$ensuredPersonAccountStateEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<EnsuredPersonAccountStateEnum>
    _$ensuredPersonAccountStateEnumValues = BuiltSet<
        EnsuredPersonAccountStateEnum>(const <EnsuredPersonAccountStateEnum>[
  _$ensuredPersonAccountStateEnum_invited,
  _$ensuredPersonAccountStateEnum_active,
  _$ensuredPersonAccountStateEnum_disabled,
  _$ensuredPersonAccountStateEnum_unknownDefaultOpenApi,
]);

Serializer<EnsuredPersonAccountStateEnum>
    _$ensuredPersonAccountStateEnumSerializer =
    _$EnsuredPersonAccountStateEnumSerializer();

class _$EnsuredPersonAccountStateEnumSerializer
    implements PrimitiveSerializer<EnsuredPersonAccountStateEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'invited': 'invited',
    'active': 'active',
    'disabled': 'disabled',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'invited': 'invited',
    'active': 'active',
    'disabled': 'disabled',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[EnsuredPersonAccountStateEnum];
  @override
  final String wireName = 'EnsuredPersonAccountStateEnum';

  @override
  Object serialize(
          Serializers serializers, EnsuredPersonAccountStateEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  EnsuredPersonAccountStateEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      EnsuredPersonAccountStateEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$EnsuredPerson extends EnsuredPerson {
  @override
  final String personId;
  @override
  final EnsuredPersonAccountStateEnum accountState;
  @override
  final bool created;
  @override
  final int rowVersion;

  factory _$EnsuredPerson([void Function(EnsuredPersonBuilder)? updates]) =>
      (EnsuredPersonBuilder()..update(updates))._build();

  _$EnsuredPerson._(
      {required this.personId,
      required this.accountState,
      required this.created,
      required this.rowVersion})
      : super._();
  @override
  EnsuredPerson rebuild(void Function(EnsuredPersonBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  EnsuredPersonBuilder toBuilder() => EnsuredPersonBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is EnsuredPerson &&
        personId == other.personId &&
        accountState == other.accountState &&
        created == other.created &&
        rowVersion == other.rowVersion;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, personId.hashCode);
    _$hash = $jc(_$hash, accountState.hashCode);
    _$hash = $jc(_$hash, created.hashCode);
    _$hash = $jc(_$hash, rowVersion.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'EnsuredPerson')
          ..add('personId', personId)
          ..add('accountState', accountState)
          ..add('created', created)
          ..add('rowVersion', rowVersion))
        .toString();
  }
}

class EnsuredPersonBuilder
    implements Builder<EnsuredPerson, EnsuredPersonBuilder> {
  _$EnsuredPerson? _$v;

  String? _personId;
  String? get personId => _$this._personId;
  set personId(String? personId) => _$this._personId = personId;

  EnsuredPersonAccountStateEnum? _accountState;
  EnsuredPersonAccountStateEnum? get accountState => _$this._accountState;
  set accountState(EnsuredPersonAccountStateEnum? accountState) =>
      _$this._accountState = accountState;

  bool? _created;
  bool? get created => _$this._created;
  set created(bool? created) => _$this._created = created;

  int? _rowVersion;
  int? get rowVersion => _$this._rowVersion;
  set rowVersion(int? rowVersion) => _$this._rowVersion = rowVersion;

  EnsuredPersonBuilder() {
    EnsuredPerson._defaults(this);
  }

  EnsuredPersonBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _personId = $v.personId;
      _accountState = $v.accountState;
      _created = $v.created;
      _rowVersion = $v.rowVersion;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(EnsuredPerson other) {
    _$v = other as _$EnsuredPerson;
  }

  @override
  void update(void Function(EnsuredPersonBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  EnsuredPerson build() => _build();

  _$EnsuredPerson _build() {
    final _$result = _$v ??
        _$EnsuredPerson._(
          personId: BuiltValueNullFieldError.checkNotNull(
              personId, r'EnsuredPerson', 'personId'),
          accountState: BuiltValueNullFieldError.checkNotNull(
              accountState, r'EnsuredPerson', 'accountState'),
          created: BuiltValueNullFieldError.checkNotNull(
              created, r'EnsuredPerson', 'created'),
          rowVersion: BuiltValueNullFieldError.checkNotNull(
              rowVersion, r'EnsuredPerson', 'rowVersion'),
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
