// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'start_tenure_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const StartTenureRequestSource_Enum _$startTenureRequestSourceEnum_election =
    const StartTenureRequestSource_Enum._('election');
const StartTenureRequestSource_Enum _$startTenureRequestSourceEnum_delegation =
    const StartTenureRequestSource_Enum._('delegation');
const StartTenureRequestSource_Enum _$startTenureRequestSourceEnum_appointment =
    const StartTenureRequestSource_Enum._('appointment');
const StartTenureRequestSource_Enum
    _$startTenureRequestSourceEnum_unknownDefaultOpenApi =
    const StartTenureRequestSource_Enum._('unknownDefaultOpenApi');

StartTenureRequestSource_Enum _$startTenureRequestSourceEnumValueOf(
    String name) {
  switch (name) {
    case 'election':
      return _$startTenureRequestSourceEnum_election;
    case 'delegation':
      return _$startTenureRequestSourceEnum_delegation;
    case 'appointment':
      return _$startTenureRequestSourceEnum_appointment;
    case 'unknownDefaultOpenApi':
      return _$startTenureRequestSourceEnum_unknownDefaultOpenApi;
    default:
      return _$startTenureRequestSourceEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<StartTenureRequestSource_Enum>
    _$startTenureRequestSourceEnumValues = BuiltSet<
        StartTenureRequestSource_Enum>(const <StartTenureRequestSource_Enum>[
  _$startTenureRequestSourceEnum_election,
  _$startTenureRequestSourceEnum_delegation,
  _$startTenureRequestSourceEnum_appointment,
  _$startTenureRequestSourceEnum_unknownDefaultOpenApi,
]);

Serializer<StartTenureRequestSource_Enum>
    _$startTenureRequestSourceEnumSerializer =
    _$StartTenureRequestSource_EnumSerializer();

class _$StartTenureRequestSource_EnumSerializer
    implements PrimitiveSerializer<StartTenureRequestSource_Enum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'election': 'election',
    'delegation': 'delegation',
    'appointment': 'appointment',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'election': 'election',
    'delegation': 'delegation',
    'appointment': 'appointment',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[StartTenureRequestSource_Enum];
  @override
  final String wireName = 'StartTenureRequestSource_Enum';

  @override
  Object serialize(
          Serializers serializers, StartTenureRequestSource_Enum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  StartTenureRequestSource_Enum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      StartTenureRequestSource_Enum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$StartTenureRequest extends StartTenureRequest {
  @override
  final String personId;
  @override
  final Date startsOn;
  @override
  final Date? plannedEndOn;
  @override
  final String? wahlperiodeId;
  @override
  final StartTenureRequestSource_Enum source_;
  @override
  final String? mandateBeschlussRef;
  @override
  final bool? succession;
  @override
  final Basis? basis;

  factory _$StartTenureRequest(
          [void Function(StartTenureRequestBuilder)? updates]) =>
      (StartTenureRequestBuilder()..update(updates))._build();

  _$StartTenureRequest._(
      {required this.personId,
      required this.startsOn,
      this.plannedEndOn,
      this.wahlperiodeId,
      required this.source_,
      this.mandateBeschlussRef,
      this.succession,
      this.basis})
      : super._();
  @override
  StartTenureRequest rebuild(
          void Function(StartTenureRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  StartTenureRequestBuilder toBuilder() =>
      StartTenureRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is StartTenureRequest &&
        personId == other.personId &&
        startsOn == other.startsOn &&
        plannedEndOn == other.plannedEndOn &&
        wahlperiodeId == other.wahlperiodeId &&
        source_ == other.source_ &&
        mandateBeschlussRef == other.mandateBeschlussRef &&
        succession == other.succession &&
        basis == other.basis;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, personId.hashCode);
    _$hash = $jc(_$hash, startsOn.hashCode);
    _$hash = $jc(_$hash, plannedEndOn.hashCode);
    _$hash = $jc(_$hash, wahlperiodeId.hashCode);
    _$hash = $jc(_$hash, source_.hashCode);
    _$hash = $jc(_$hash, mandateBeschlussRef.hashCode);
    _$hash = $jc(_$hash, succession.hashCode);
    _$hash = $jc(_$hash, basis.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'StartTenureRequest')
          ..add('personId', personId)
          ..add('startsOn', startsOn)
          ..add('plannedEndOn', plannedEndOn)
          ..add('wahlperiodeId', wahlperiodeId)
          ..add('source_', source_)
          ..add('mandateBeschlussRef', mandateBeschlussRef)
          ..add('succession', succession)
          ..add('basis', basis))
        .toString();
  }
}

class StartTenureRequestBuilder
    implements Builder<StartTenureRequest, StartTenureRequestBuilder> {
  _$StartTenureRequest? _$v;

  String? _personId;
  String? get personId => _$this._personId;
  set personId(String? personId) => _$this._personId = personId;

  Date? _startsOn;
  Date? get startsOn => _$this._startsOn;
  set startsOn(Date? startsOn) => _$this._startsOn = startsOn;

  Date? _plannedEndOn;
  Date? get plannedEndOn => _$this._plannedEndOn;
  set plannedEndOn(Date? plannedEndOn) => _$this._plannedEndOn = plannedEndOn;

  String? _wahlperiodeId;
  String? get wahlperiodeId => _$this._wahlperiodeId;
  set wahlperiodeId(String? wahlperiodeId) =>
      _$this._wahlperiodeId = wahlperiodeId;

  StartTenureRequestSource_Enum? _source_;
  StartTenureRequestSource_Enum? get source_ => _$this._source_;
  set source_(StartTenureRequestSource_Enum? source_) =>
      _$this._source_ = source_;

  String? _mandateBeschlussRef;
  String? get mandateBeschlussRef => _$this._mandateBeschlussRef;
  set mandateBeschlussRef(String? mandateBeschlussRef) =>
      _$this._mandateBeschlussRef = mandateBeschlussRef;

  bool? _succession;
  bool? get succession => _$this._succession;
  set succession(bool? succession) => _$this._succession = succession;

  BasisBuilder? _basis;
  BasisBuilder get basis => _$this._basis ??= BasisBuilder();
  set basis(BasisBuilder? basis) => _$this._basis = basis;

  StartTenureRequestBuilder() {
    StartTenureRequest._defaults(this);
  }

  StartTenureRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _personId = $v.personId;
      _startsOn = $v.startsOn;
      _plannedEndOn = $v.plannedEndOn;
      _wahlperiodeId = $v.wahlperiodeId;
      _source_ = $v.source_;
      _mandateBeschlussRef = $v.mandateBeschlussRef;
      _succession = $v.succession;
      _basis = $v.basis?.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(StartTenureRequest other) {
    _$v = other as _$StartTenureRequest;
  }

  @override
  void update(void Function(StartTenureRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  StartTenureRequest build() => _build();

  _$StartTenureRequest _build() {
    _$StartTenureRequest _$result;
    try {
      _$result = _$v ??
          _$StartTenureRequest._(
            personId: BuiltValueNullFieldError.checkNotNull(
                personId, r'StartTenureRequest', 'personId'),
            startsOn: BuiltValueNullFieldError.checkNotNull(
                startsOn, r'StartTenureRequest', 'startsOn'),
            plannedEndOn: plannedEndOn,
            wahlperiodeId: wahlperiodeId,
            source_: BuiltValueNullFieldError.checkNotNull(
                source_, r'StartTenureRequest', 'source_'),
            mandateBeschlussRef: mandateBeschlussRef,
            succession: succession,
            basis: _basis?.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'basis';
        _basis?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'StartTenureRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
