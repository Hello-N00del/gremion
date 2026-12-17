// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'end_membership_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const EndMembershipRequestEndReasonEnum
    _$endMembershipRequestEndReasonEnum_termEnd =
    const EndMembershipRequestEndReasonEnum._('termEnd');
const EndMembershipRequestEndReasonEnum
    _$endMembershipRequestEndReasonEnum_resigned =
    const EndMembershipRequestEndReasonEnum._('resigned');
const EndMembershipRequestEndReasonEnum
    _$endMembershipRequestEndReasonEnum_removed =
    const EndMembershipRequestEndReasonEnum._('removed');
const EndMembershipRequestEndReasonEnum
    _$endMembershipRequestEndReasonEnum_dataCorrection =
    const EndMembershipRequestEndReasonEnum._('dataCorrection');
const EndMembershipRequestEndReasonEnum
    _$endMembershipRequestEndReasonEnum_unknownDefaultOpenApi =
    const EndMembershipRequestEndReasonEnum._('unknownDefaultOpenApi');

EndMembershipRequestEndReasonEnum _$endMembershipRequestEndReasonEnumValueOf(
    String name) {
  switch (name) {
    case 'termEnd':
      return _$endMembershipRequestEndReasonEnum_termEnd;
    case 'resigned':
      return _$endMembershipRequestEndReasonEnum_resigned;
    case 'removed':
      return _$endMembershipRequestEndReasonEnum_removed;
    case 'dataCorrection':
      return _$endMembershipRequestEndReasonEnum_dataCorrection;
    case 'unknownDefaultOpenApi':
      return _$endMembershipRequestEndReasonEnum_unknownDefaultOpenApi;
    default:
      return _$endMembershipRequestEndReasonEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<EndMembershipRequestEndReasonEnum>
    _$endMembershipRequestEndReasonEnumValues = BuiltSet<
        EndMembershipRequestEndReasonEnum>(const <EndMembershipRequestEndReasonEnum>[
  _$endMembershipRequestEndReasonEnum_termEnd,
  _$endMembershipRequestEndReasonEnum_resigned,
  _$endMembershipRequestEndReasonEnum_removed,
  _$endMembershipRequestEndReasonEnum_dataCorrection,
  _$endMembershipRequestEndReasonEnum_unknownDefaultOpenApi,
]);

Serializer<EndMembershipRequestEndReasonEnum>
    _$endMembershipRequestEndReasonEnumSerializer =
    _$EndMembershipRequestEndReasonEnumSerializer();

class _$EndMembershipRequestEndReasonEnumSerializer
    implements PrimitiveSerializer<EndMembershipRequestEndReasonEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'termEnd': 'term_end',
    'resigned': 'resigned',
    'removed': 'removed',
    'dataCorrection': 'data_correction',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'term_end': 'termEnd',
    'resigned': 'resigned',
    'removed': 'removed',
    'data_correction': 'dataCorrection',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[EndMembershipRequestEndReasonEnum];
  @override
  final String wireName = 'EndMembershipRequestEndReasonEnum';

  @override
  Object serialize(
          Serializers serializers, EndMembershipRequestEndReasonEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  EndMembershipRequestEndReasonEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      EndMembershipRequestEndReasonEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$EndMembershipRequest extends EndMembershipRequest {
  @override
  final EndMembershipRequestEndReasonEnum? endReason;
  @override
  final Date? endedOn;
  @override
  final bool? now;
  @override
  final Basis? basis;

  factory _$EndMembershipRequest(
          [void Function(EndMembershipRequestBuilder)? updates]) =>
      (EndMembershipRequestBuilder()..update(updates))._build();

  _$EndMembershipRequest._({this.endReason, this.endedOn, this.now, this.basis})
      : super._();
  @override
  EndMembershipRequest rebuild(
          void Function(EndMembershipRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  EndMembershipRequestBuilder toBuilder() =>
      EndMembershipRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is EndMembershipRequest &&
        endReason == other.endReason &&
        endedOn == other.endedOn &&
        now == other.now &&
        basis == other.basis;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, endReason.hashCode);
    _$hash = $jc(_$hash, endedOn.hashCode);
    _$hash = $jc(_$hash, now.hashCode);
    _$hash = $jc(_$hash, basis.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'EndMembershipRequest')
          ..add('endReason', endReason)
          ..add('endedOn', endedOn)
          ..add('now', now)
          ..add('basis', basis))
        .toString();
  }
}

class EndMembershipRequestBuilder
    implements Builder<EndMembershipRequest, EndMembershipRequestBuilder> {
  _$EndMembershipRequest? _$v;

  EndMembershipRequestEndReasonEnum? _endReason;
  EndMembershipRequestEndReasonEnum? get endReason => _$this._endReason;
  set endReason(EndMembershipRequestEndReasonEnum? endReason) =>
      _$this._endReason = endReason;

  Date? _endedOn;
  Date? get endedOn => _$this._endedOn;
  set endedOn(Date? endedOn) => _$this._endedOn = endedOn;

  bool? _now;
  bool? get now => _$this._now;
  set now(bool? now) => _$this._now = now;

  BasisBuilder? _basis;
  BasisBuilder get basis => _$this._basis ??= BasisBuilder();
  set basis(BasisBuilder? basis) => _$this._basis = basis;

  EndMembershipRequestBuilder() {
    EndMembershipRequest._defaults(this);
  }

  EndMembershipRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _endReason = $v.endReason;
      _endedOn = $v.endedOn;
      _now = $v.now;
      _basis = $v.basis?.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(EndMembershipRequest other) {
    _$v = other as _$EndMembershipRequest;
  }

  @override
  void update(void Function(EndMembershipRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  EndMembershipRequest build() => _build();

  _$EndMembershipRequest _build() {
    _$EndMembershipRequest _$result;
    try {
      _$result = _$v ??
          _$EndMembershipRequest._(
            endReason: endReason,
            endedOn: endedOn,
            now: now,
            basis: _basis?.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'basis';
        _basis?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'EndMembershipRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
