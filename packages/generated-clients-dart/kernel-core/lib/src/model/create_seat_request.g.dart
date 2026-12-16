// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'create_seat_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const CreateSeatRequestSeatKindEnum
    _$createSeatRequestSeatKindEnum_votingMember =
    const CreateSeatRequestSeatKindEnum._('votingMember');
const CreateSeatRequestSeatKindEnum _$createSeatRequestSeatKindEnum_office =
    const CreateSeatRequestSeatKindEnum._('office');
const CreateSeatRequestSeatKindEnum _$createSeatRequestSeatKindEnum_advisory =
    const CreateSeatRequestSeatKindEnum._('advisory');
const CreateSeatRequestSeatKindEnum
    _$createSeatRequestSeatKindEnum_unknownDefaultOpenApi =
    const CreateSeatRequestSeatKindEnum._('unknownDefaultOpenApi');

CreateSeatRequestSeatKindEnum _$createSeatRequestSeatKindEnumValueOf(
    String name) {
  switch (name) {
    case 'votingMember':
      return _$createSeatRequestSeatKindEnum_votingMember;
    case 'office':
      return _$createSeatRequestSeatKindEnum_office;
    case 'advisory':
      return _$createSeatRequestSeatKindEnum_advisory;
    case 'unknownDefaultOpenApi':
      return _$createSeatRequestSeatKindEnum_unknownDefaultOpenApi;
    default:
      return _$createSeatRequestSeatKindEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<CreateSeatRequestSeatKindEnum>
    _$createSeatRequestSeatKindEnumValues = BuiltSet<
        CreateSeatRequestSeatKindEnum>(const <CreateSeatRequestSeatKindEnum>[
  _$createSeatRequestSeatKindEnum_votingMember,
  _$createSeatRequestSeatKindEnum_office,
  _$createSeatRequestSeatKindEnum_advisory,
  _$createSeatRequestSeatKindEnum_unknownDefaultOpenApi,
]);

const CreateSeatRequestFillModeEnum
    _$createSeatRequestFillModeEnum_directElection =
    const CreateSeatRequestFillModeEnum._('directElection');
const CreateSeatRequestFillModeEnum _$createSeatRequestFillModeEnum_delegation =
    const CreateSeatRequestFillModeEnum._('delegation');
const CreateSeatRequestFillModeEnum
    _$createSeatRequestFillModeEnum_appointment =
    const CreateSeatRequestFillModeEnum._('appointment');
const CreateSeatRequestFillModeEnum
    _$createSeatRequestFillModeEnum_unknownDefaultOpenApi =
    const CreateSeatRequestFillModeEnum._('unknownDefaultOpenApi');

CreateSeatRequestFillModeEnum _$createSeatRequestFillModeEnumValueOf(
    String name) {
  switch (name) {
    case 'directElection':
      return _$createSeatRequestFillModeEnum_directElection;
    case 'delegation':
      return _$createSeatRequestFillModeEnum_delegation;
    case 'appointment':
      return _$createSeatRequestFillModeEnum_appointment;
    case 'unknownDefaultOpenApi':
      return _$createSeatRequestFillModeEnum_unknownDefaultOpenApi;
    default:
      return _$createSeatRequestFillModeEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<CreateSeatRequestFillModeEnum>
    _$createSeatRequestFillModeEnumValues = BuiltSet<
        CreateSeatRequestFillModeEnum>(const <CreateSeatRequestFillModeEnum>[
  _$createSeatRequestFillModeEnum_directElection,
  _$createSeatRequestFillModeEnum_delegation,
  _$createSeatRequestFillModeEnum_appointment,
  _$createSeatRequestFillModeEnum_unknownDefaultOpenApi,
]);

const CreateSeatRequestHolderCardinalityEnum
    _$createSeatRequestHolderCardinalityEnum_single =
    const CreateSeatRequestHolderCardinalityEnum._('single');
const CreateSeatRequestHolderCardinalityEnum
    _$createSeatRequestHolderCardinalityEnum_multiple =
    const CreateSeatRequestHolderCardinalityEnum._('multiple');
const CreateSeatRequestHolderCardinalityEnum
    _$createSeatRequestHolderCardinalityEnum_unknownDefaultOpenApi =
    const CreateSeatRequestHolderCardinalityEnum._('unknownDefaultOpenApi');

CreateSeatRequestHolderCardinalityEnum
    _$createSeatRequestHolderCardinalityEnumValueOf(String name) {
  switch (name) {
    case 'single':
      return _$createSeatRequestHolderCardinalityEnum_single;
    case 'multiple':
      return _$createSeatRequestHolderCardinalityEnum_multiple;
    case 'unknownDefaultOpenApi':
      return _$createSeatRequestHolderCardinalityEnum_unknownDefaultOpenApi;
    default:
      return _$createSeatRequestHolderCardinalityEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<CreateSeatRequestHolderCardinalityEnum>
    _$createSeatRequestHolderCardinalityEnumValues = BuiltSet<
        CreateSeatRequestHolderCardinalityEnum>(const <CreateSeatRequestHolderCardinalityEnum>[
  _$createSeatRequestHolderCardinalityEnum_single,
  _$createSeatRequestHolderCardinalityEnum_multiple,
  _$createSeatRequestHolderCardinalityEnum_unknownDefaultOpenApi,
]);

Serializer<CreateSeatRequestSeatKindEnum>
    _$createSeatRequestSeatKindEnumSerializer =
    _$CreateSeatRequestSeatKindEnumSerializer();
Serializer<CreateSeatRequestFillModeEnum>
    _$createSeatRequestFillModeEnumSerializer =
    _$CreateSeatRequestFillModeEnumSerializer();
Serializer<CreateSeatRequestHolderCardinalityEnum>
    _$createSeatRequestHolderCardinalityEnumSerializer =
    _$CreateSeatRequestHolderCardinalityEnumSerializer();

class _$CreateSeatRequestSeatKindEnumSerializer
    implements PrimitiveSerializer<CreateSeatRequestSeatKindEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'votingMember': 'voting_member',
    'office': 'office',
    'advisory': 'advisory',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'voting_member': 'votingMember',
    'office': 'office',
    'advisory': 'advisory',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[CreateSeatRequestSeatKindEnum];
  @override
  final String wireName = 'CreateSeatRequestSeatKindEnum';

  @override
  Object serialize(
          Serializers serializers, CreateSeatRequestSeatKindEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  CreateSeatRequestSeatKindEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      CreateSeatRequestSeatKindEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$CreateSeatRequestFillModeEnumSerializer
    implements PrimitiveSerializer<CreateSeatRequestFillModeEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'directElection': 'direct_election',
    'delegation': 'delegation',
    'appointment': 'appointment',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'direct_election': 'directElection',
    'delegation': 'delegation',
    'appointment': 'appointment',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[CreateSeatRequestFillModeEnum];
  @override
  final String wireName = 'CreateSeatRequestFillModeEnum';

  @override
  Object serialize(
          Serializers serializers, CreateSeatRequestFillModeEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  CreateSeatRequestFillModeEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      CreateSeatRequestFillModeEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$CreateSeatRequestHolderCardinalityEnumSerializer
    implements PrimitiveSerializer<CreateSeatRequestHolderCardinalityEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'single': 'single',
    'multiple': 'multiple',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'single': 'single',
    'multiple': 'multiple',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[
    CreateSeatRequestHolderCardinalityEnum
  ];
  @override
  final String wireName = 'CreateSeatRequestHolderCardinalityEnum';

  @override
  Object serialize(Serializers serializers,
          CreateSeatRequestHolderCardinalityEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  CreateSeatRequestHolderCardinalityEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      CreateSeatRequestHolderCardinalityEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$CreateSeatRequest extends CreateSeatRequest {
  @override
  final String orgUnitId;
  @override
  final String title;
  @override
  final CreateSeatRequestSeatKindEnum seatKind;
  @override
  final CreateSeatRequestFillModeEnum fillMode;
  @override
  final bool voting;
  @override
  final CreateSeatRequestHolderCardinalityEnum? holderCardinality;
  @override
  final String? delegatingBodyId;
  @override
  final int? graceDays;
  @override
  final String? templateKey;

  factory _$CreateSeatRequest(
          [void Function(CreateSeatRequestBuilder)? updates]) =>
      (CreateSeatRequestBuilder()..update(updates))._build();

  _$CreateSeatRequest._(
      {required this.orgUnitId,
      required this.title,
      required this.seatKind,
      required this.fillMode,
      required this.voting,
      this.holderCardinality,
      this.delegatingBodyId,
      this.graceDays,
      this.templateKey})
      : super._();
  @override
  CreateSeatRequest rebuild(void Function(CreateSeatRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  CreateSeatRequestBuilder toBuilder() =>
      CreateSeatRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is CreateSeatRequest &&
        orgUnitId == other.orgUnitId &&
        title == other.title &&
        seatKind == other.seatKind &&
        fillMode == other.fillMode &&
        voting == other.voting &&
        holderCardinality == other.holderCardinality &&
        delegatingBodyId == other.delegatingBodyId &&
        graceDays == other.graceDays &&
        templateKey == other.templateKey;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, orgUnitId.hashCode);
    _$hash = $jc(_$hash, title.hashCode);
    _$hash = $jc(_$hash, seatKind.hashCode);
    _$hash = $jc(_$hash, fillMode.hashCode);
    _$hash = $jc(_$hash, voting.hashCode);
    _$hash = $jc(_$hash, holderCardinality.hashCode);
    _$hash = $jc(_$hash, delegatingBodyId.hashCode);
    _$hash = $jc(_$hash, graceDays.hashCode);
    _$hash = $jc(_$hash, templateKey.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'CreateSeatRequest')
          ..add('orgUnitId', orgUnitId)
          ..add('title', title)
          ..add('seatKind', seatKind)
          ..add('fillMode', fillMode)
          ..add('voting', voting)
          ..add('holderCardinality', holderCardinality)
          ..add('delegatingBodyId', delegatingBodyId)
          ..add('graceDays', graceDays)
          ..add('templateKey', templateKey))
        .toString();
  }
}

class CreateSeatRequestBuilder
    implements Builder<CreateSeatRequest, CreateSeatRequestBuilder> {
  _$CreateSeatRequest? _$v;

  String? _orgUnitId;
  String? get orgUnitId => _$this._orgUnitId;
  set orgUnitId(String? orgUnitId) => _$this._orgUnitId = orgUnitId;

  String? _title;
  String? get title => _$this._title;
  set title(String? title) => _$this._title = title;

  CreateSeatRequestSeatKindEnum? _seatKind;
  CreateSeatRequestSeatKindEnum? get seatKind => _$this._seatKind;
  set seatKind(CreateSeatRequestSeatKindEnum? seatKind) =>
      _$this._seatKind = seatKind;

  CreateSeatRequestFillModeEnum? _fillMode;
  CreateSeatRequestFillModeEnum? get fillMode => _$this._fillMode;
  set fillMode(CreateSeatRequestFillModeEnum? fillMode) =>
      _$this._fillMode = fillMode;

  bool? _voting;
  bool? get voting => _$this._voting;
  set voting(bool? voting) => _$this._voting = voting;

  CreateSeatRequestHolderCardinalityEnum? _holderCardinality;
  CreateSeatRequestHolderCardinalityEnum? get holderCardinality =>
      _$this._holderCardinality;
  set holderCardinality(
          CreateSeatRequestHolderCardinalityEnum? holderCardinality) =>
      _$this._holderCardinality = holderCardinality;

  String? _delegatingBodyId;
  String? get delegatingBodyId => _$this._delegatingBodyId;
  set delegatingBodyId(String? delegatingBodyId) =>
      _$this._delegatingBodyId = delegatingBodyId;

  int? _graceDays;
  int? get graceDays => _$this._graceDays;
  set graceDays(int? graceDays) => _$this._graceDays = graceDays;

  String? _templateKey;
  String? get templateKey => _$this._templateKey;
  set templateKey(String? templateKey) => _$this._templateKey = templateKey;

  CreateSeatRequestBuilder() {
    CreateSeatRequest._defaults(this);
  }

  CreateSeatRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _orgUnitId = $v.orgUnitId;
      _title = $v.title;
      _seatKind = $v.seatKind;
      _fillMode = $v.fillMode;
      _voting = $v.voting;
      _holderCardinality = $v.holderCardinality;
      _delegatingBodyId = $v.delegatingBodyId;
      _graceDays = $v.graceDays;
      _templateKey = $v.templateKey;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(CreateSeatRequest other) {
    _$v = other as _$CreateSeatRequest;
  }

  @override
  void update(void Function(CreateSeatRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  CreateSeatRequest build() => _build();

  _$CreateSeatRequest _build() {
    final _$result = _$v ??
        _$CreateSeatRequest._(
          orgUnitId: BuiltValueNullFieldError.checkNotNull(
              orgUnitId, r'CreateSeatRequest', 'orgUnitId'),
          title: BuiltValueNullFieldError.checkNotNull(
              title, r'CreateSeatRequest', 'title'),
          seatKind: BuiltValueNullFieldError.checkNotNull(
              seatKind, r'CreateSeatRequest', 'seatKind'),
          fillMode: BuiltValueNullFieldError.checkNotNull(
              fillMode, r'CreateSeatRequest', 'fillMode'),
          voting: BuiltValueNullFieldError.checkNotNull(
              voting, r'CreateSeatRequest', 'voting'),
          holderCardinality: holderCardinality,
          delegatingBodyId: delegatingBodyId,
          graceDays: graceDays,
          templateKey: templateKey,
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
