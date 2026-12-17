//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:gremion_kernel_core_client/src/model/basis.dart';
import 'package:gremion_kernel_core_client/src/model/date.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'correct_membership_request.g.dart';

/// CorrectMembershipRequest
///
/// Properties:
/// * [voting] - true on a non-voting helper gives the vote and the standing together (an initiative member) and names its basis; false on an initiative member is the reverse.
/// * [validFrom] 
/// * [validUntil] 
/// * [wahlperiodeId] 
/// * [basis] 
/// * [expectedVersion] 
@BuiltValue()
abstract class CorrectMembershipRequest implements Built<CorrectMembershipRequest, CorrectMembershipRequestBuilder> {
  /// true on a non-voting helper gives the vote and the standing together (an initiative member) and names its basis; false on an initiative member is the reverse.
  @BuiltValueField(wireName: r'voting')
  bool? get voting;

  @BuiltValueField(wireName: r'validFrom')
  Date? get validFrom;

  @BuiltValueField(wireName: r'validUntil')
  Date? get validUntil;

  @BuiltValueField(wireName: r'wahlperiodeId')
  String? get wahlperiodeId;

  @BuiltValueField(wireName: r'basis')
  Basis? get basis;

  @BuiltValueField(wireName: r'expectedVersion')
  int? get expectedVersion;

  CorrectMembershipRequest._();

  factory CorrectMembershipRequest([void updates(CorrectMembershipRequestBuilder b)]) = _$CorrectMembershipRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(CorrectMembershipRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<CorrectMembershipRequest> get serializer => _$CorrectMembershipRequestSerializer();
}

class _$CorrectMembershipRequestSerializer implements PrimitiveSerializer<CorrectMembershipRequest> {
  @override
  final Iterable<Type> types = const [CorrectMembershipRequest, _$CorrectMembershipRequest];

  @override
  final String wireName = r'CorrectMembershipRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    CorrectMembershipRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    if (object.voting != null) {
      yield r'voting';
      yield serializers.serialize(
        object.voting,
        specifiedType: const FullType(bool),
      );
    }
    if (object.validFrom != null) {
      yield r'validFrom';
      yield serializers.serialize(
        object.validFrom,
        specifiedType: const FullType(Date),
      );
    }
    if (object.validUntil != null) {
      yield r'validUntil';
      yield serializers.serialize(
        object.validUntil,
        specifiedType: const FullType.nullable(Date),
      );
    }
    if (object.wahlperiodeId != null) {
      yield r'wahlperiodeId';
      yield serializers.serialize(
        object.wahlperiodeId,
        specifiedType: const FullType.nullable(String),
      );
    }
    if (object.basis != null) {
      yield r'basis';
      yield serializers.serialize(
        object.basis,
        specifiedType: const FullType(Basis),
      );
    }
    if (object.expectedVersion != null) {
      yield r'expectedVersion';
      yield serializers.serialize(
        object.expectedVersion,
        specifiedType: const FullType(int),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    CorrectMembershipRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required CorrectMembershipRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'voting':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(bool),
          ) as bool;
          result.voting = valueDes;
          break;
        case r'validFrom':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(Date),
          ) as Date;
          result.validFrom = valueDes;
          break;
        case r'validUntil':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(Date),
          ) as Date?;
          if (valueDes == null) continue;
          result.validUntil = valueDes;
          break;
        case r'wahlperiodeId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.wahlperiodeId = valueDes;
          break;
        case r'basis':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(Basis),
          ) as Basis;
          result.basis.replace(valueDes);
          break;
        case r'expectedVersion':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.expectedVersion = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  CorrectMembershipRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = CorrectMembershipRequestBuilder();
    final serializedList = (serialized as Iterable<Object?>).toList();
    final unhandled = <Object?>[];
    _deserializeProperties(
      serializers,
      serialized,
      specifiedType: specifiedType,
      serializedList: serializedList,
      unhandled: unhandled,
      result: result,
    );
    return result.build();
  }
}

